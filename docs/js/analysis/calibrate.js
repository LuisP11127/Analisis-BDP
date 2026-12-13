// Calibración de lo esperado (goles o puntos de cada equipo) con las
// probabilidades base del resultado y del total (modelo + mercado). Así los
// mercados que se simulan (mitades, marcador exacto, combinados...) quedan
// coherentes con lo que dicen las cuotas principales, aunque el modelo propio
// tenga pocos datos o no exista.
import { clamp, logit, normCdf } from '../util.js';
import { parseMarketId } from './catalog.js';
import { scoreMatrix, scoreOutcomes } from './models.js';

// Valores de partida cuando no hay modelo (solo cuotas).
const PRIOR_GOALS = {
  football: [1.45, 1.15],
  futsal: [3.1, 2.7],
  'ice-hockey': [3.1, 2.8],
  handball: [28, 26],
  baseball: [4.6, 4.3],
  waterpolo: [11, 10],
  floorball: [5, 4.4],
  bandy: [5, 4.2],
};
const PRIOR_POINTS = { basketball: 200, 'american-football': 44, rugby: 46, 'aussie-rules': 165 };

// Nelder-Mead en 2 dimensiones (suficiente para 2 parámetros).
function minimize(f, x0, step, iters = 80) {
  let s = [x0, [x0[0] + step[0], x0[1]], [x0[0], x0[1] + step[1]]].map((x) => ({ x, v: f(x) }));
  for (let i = 0; i < iters; i++) {
    s.sort((a, b) => a.v - b.v);
    const [b, g, w] = s;
    const c = [(b.x[0] + g.x[0]) / 2, (b.x[1] + g.x[1]) / 2];
    const at = (t) => [c[0] + t * (w.x[0] - c[0]), c[1] + t * (w.x[1] - c[1])];
    const r = { x: at(-1) };
    r.v = f(r.x);
    if (r.v < b.v) {
      const e = { x: at(-2) };
      e.v = f(e.x);
      s = [b, g, e.v < r.v ? e : r];
    } else if (r.v < g.v) s = [b, g, r];
    else {
      const k = { x: at(0.5) };
      k.v = f(k.x);
      if (k.v < w.v) s = [b, g, k];
      else s = [b, ...[g, w].map((p) => ({ x: [(b.x[0] + p.x[0]) / 2, (b.x[1] + p.x[1]) / 2] })).map((p) => ({ ...p, v: f(p.x) }))];
    }
    if (Math.abs(s[0].v - s[2].v) < 1e-10) break;
  }
  s.sort((a, b) => a.v - b.v);
  return s[0].x;
}

// targets: [{ market: '1X2'|'ML'|'OU'|'HCP', sel, line, p }] (probabilidades base).
// Devuelve el "expected" ajustado (mismo formato que el de models.js) o el
// original si no hay nada con qué calibrar.
export function calibrateExpected(sport, cfg, expected, targets) {
  const useful = targets.filter((t) => t.p > 0.01 && t.p < 0.99 && ['1X2', 'ML', 'OU', 'HCP'].includes(t.market));
  // Hace falta algo del resultado (o hándicap) y algo del total; con una sola
  // cosa el ajuste es ambiguo y se usa el modelo tal cual.
  const hasResult = useful.some((t) => t.market !== 'OU');
  const hasTotal = useful.some((t) => t.market === 'OU');
  if (!hasResult || (!hasTotal && !expected)) return expected;
  const err = (pred, p) => (logit(clamp(pred, 0.002, 0.998)) - logit(p)) ** 2;

  if (cfg.model === 'goals') {
    const prior = expected ? [expected.home, expected.away] : PRIOR_GOALS[sport] || [1.4, 1.1];
    const dixonColes = sport === 'football';
    const share = cfg.neutral ? 0.5 : 0.53;
    // Entre 0.02 y 60 goles por equipo: una línea fuera de lo normal no lleva el ajuste al infinito.
    const lim = (x) => clamp(x, Math.log(0.02), Math.log(60));
    const loss = ([a0, b0]) => {
      const a = lim(a0);
      const b = lim(b0);
      const lh = Math.exp(a);
      const la = Math.exp(b);
      const o = scoreOutcomes(scoreMatrix(lh, la, { dixonColes }));
      let s = 0;
      for (const t of useful) {
        let pred;
        if (t.market === '1X2') pred = o[t.sel];
        else if (t.market === 'ML') pred = t.sel === 'home' ? o.home + share * o.draw : o.away + (1 - share) * o.draw;
        else if (t.market === 'OU') pred = t.sel === 'over' ? o.over(t.line) : 1 - o.over(t.line);
        else pred = t.sel === 'home' ? o.handicap(t.line) : 1 - o.handicap(t.line); // línea = hándicap del local
        s += err(pred, t.p);
      }
      // Sin total en el mercado se mantiene el total del modelo.
      if (!hasTotal) s += 4 * (Math.log(lh + la) - Math.log(prior[0] + prior[1])) ** 2;
      return s;
    };
    const [a, b] = minimize(loss, [Math.log(prior[0]), Math.log(prior[1])], [0.15, 0.15]).map(lim);
    const lh = Math.exp(a);
    const la = Math.exp(b);
    return { ...(expected || {}), home: lh, away: la, total: lh + la, sdTotal: Math.sqrt(lh + la), margin: lh - la, sdMargin: Math.sqrt(lh + la), calibrated: true };
  }

  if (cfg.model === 'points') {
    const total0 = expected?.total ?? useful.find((t) => t.market === 'OU')?.line ?? PRIOR_POINTS[sport] ?? 100;
    const sdM = expected?.sdMargin ?? (cfg.sdMarginAbs || Math.max(4, (cfg.sdMargin || 0.055) * total0));
    const sdT = expected?.sdTotal ?? (cfg.sdTotalAbs || Math.max(5, (cfg.sdTotal || 0.08) * total0));
    const loss = ([total, margin]) => {
      let s = 0;
      for (const t of useful) {
        let pred;
        if (t.market === 'ML' || t.market === '1X2') {
          const ph = normCdf(margin / sdM);
          pred = t.sel === 'home' ? ph : t.sel === 'away' ? 1 - ph : null;
        } else if (t.market === 'OU') pred = 1 - normCdf((t.line - total) / sdT);
        else pred = normCdf((margin + t.line) / sdM); // línea = hándicap del local
        if ((t.market === 'OU' && t.sel === 'under') || (t.market === 'HCP' && t.sel === 'away')) pred = 1 - pred;
        if (pred != null) s += err(pred, t.p);
      }
      if (!hasTotal) s += ((total - total0) / sdT) ** 2;
      return s;
    };
    const [total, margin] = minimize(loss, [total0, expected?.margin ?? 0], [sdT / 2, sdM / 2]);
    return { ...(expected || {}), home: (total + margin) / 2, away: (total - margin) / 2, total, margin, sdTotal: sdT, sdMargin: sdM, calibrated: true };
  }
  return expected;
}

// ---- Estadísticas (córners, tarjetas, tiros...) ----

// Binomial negativa (k = dispersión; sin k, Poisson) hasta `max`.
function nbPmf(mean, k, max) {
  if (!(mean >= 0) || !Number.isFinite(mean)) mean = 0;
  max = Number.isFinite(max) ? Math.min(Math.max(0, Math.floor(max)), 3000) : 0;
  const p = new Array(max + 1).fill(0);
  if (!k || k > 200) {
    p[0] = Math.exp(-mean);
    for (let i = 1; i <= max; i++) p[i] = (p[i - 1] * mean) / i;
    return p;
  }
  const q = k / (k + mean);
  p[0] = q ** k;
  for (let i = 1; i <= max; i++) p[i] = (p[i - 1] * (k + i - 1) * (1 - q)) / i;
  return p;
}

// Distribuciones del total (i + j) y de la diferencia (i - j, desplazada en
// pa.length - 1) de dos conteos: se arman una vez por promedio probado y cada
// mercado se lee de ellas (antes se recorría la tabla entera por mercado).
function statDists(ph, pa) {
  const tot = new Float64Array(ph.length + pa.length - 1);
  const diff = new Float64Array(ph.length + pa.length - 1);
  const off = pa.length - 1;
  for (let i = 0; i < ph.length; i++) {
    if (ph[i] < 1e-12) continue;
    for (let j = 0; j < pa.length; j++) {
      const w = ph[i] * pa[j];
      tot[i + j] += w;
      diff[i - j + off] += w;
    }
  }
  return { tot, diff, off };
}

// Probabilidad de un mercado de estadística con las distribuciones de statDists.
export function statProbFast(spec, sel, line, ph, pa, d) {
  let p = 0;
  if (spec.t === 'OU' || spec.t === 'OU3') {
    const dist = spec.team === 'home' ? ph : spec.team === 'away' ? pa : d.tot;
    for (let v = 0; v < dist.length; v++) if (sel === 'over' ? v > line : sel === 'under' ? v < line : v === line) p += dist[v];
  } else if (spec.t === 'HCP' || spec.t === '1X2') {
    for (let k = 0; k < d.diff.length; k++) {
      const x = k - d.off; // local - visitante
      const ok = spec.t === 'HCP' ? (sel === 'home' ? x + line > 0 : x + line < 0) : sel === 'home' ? x > 0 : sel === 'away' ? x < 0 : x === 0;
      if (ok) p += d.diff[k];
    }
  }
  return p;
}

// Probabilidad de un mercado de estadística con los promedios (h, a).
export function statProb(spec, sel, line, ph, pa) {
  let p = 0;
  for (let i = 0; i < ph.length; i++) {
    if (ph[i] < 1e-9) continue;
    for (let j = 0; j < pa.length; j++) {
      const w = ph[i] * pa[j];
      if (w < 1e-12) continue;
      const v = spec.team === 'home' ? i : spec.team === 'away' ? j : i + j;
      let ok = false;
      if (spec.t === 'OU' || spec.t === 'OU3') ok = sel === 'over' ? v > line : sel === 'under' ? v < line : v === line;
      else if (spec.t === 'HCP') ok = sel === 'home' ? i - j + line > 0 : i - j + line < 0;
      else if (spec.t === '1X2') ok = sel === 'home' ? i > j : sel === 'away' ? i < j : i === j;
      if (ok) p += w;
    }
  }
  return p;
}

// Ajusta los promedios de cada estadística a las cuotas de la casa (más/menos,
// hándicap y 1X2 de córners, tarjetas...) y los mezcla con los de los equipos.
// priors: simulate.statPriors(); pMarket: Map(clave -> probabilidad sin margen).
export function fitStatMeans(priors, pMarket) {
  const out = {};
  const keys = [...pMarket.entries()];
  for (const [name, prior] of Object.entries(priors)) {
    const targets = [];
    for (const [key, p] of keys) {
      const [market, sel, line] = key.split('|');
      const spec = parseMarketId(market);
      if (!spec || spec.stat !== name || spec.scope !== 'ft' || !['OU', 'OU3', 'HCP', '1X2'].includes(spec.t)) continue;
      const l = line === '' ? null : Number(line);
      // Líneas asiáticas enteras o de cuarto: la devolución complica la cuenta; se usan las .5 y las de 3 opciones.
      if ((spec.t === 'OU' || spec.t === 'HCP') && !(Math.abs((l % 1) - 0.5) < 1e-9 || Math.abs((l % 1) + 0.5) < 1e-9)) continue;
      if (p > 0.02 && p < 0.98) targets.push({ spec, sel, line: l, p });
    }
    // Sin cuotas o con promedios de cientos (pases): se dejan los de los equipos
    // (la cuenta exacta con cientos de valores por equipo tardaría demasiado).
    if (!targets.length || !(prior.h > 0 && prior.a > 0 && prior.h + prior.a <= 150)) {
      out[name] = prior;
      continue;
    }
    const max = (m) => Math.ceil(m + 8 * Math.sqrt(m * (1 + m / (prior.k || 1e9))) + 5);
    // Solo con hándicap (o 1X2) la casa fija la diferencia pero no el total: sin
    // ancla los promedios crecían sin límite (miles de córners) y el cálculo no
    // terminaba. El total se ancla a los equipos y los promedios no salen de ×4.
    const la = Math.log(prior.h);
    const lb = Math.log(prior.a);
    const hasTotal = targets.some((t) => t.spec.t === 'OU' || t.spec.t === 'OU3');
    const bound = (x, l) => clamp(x, l - Math.log(4), l + Math.log(4));
    const loss = ([a0, b0]) => {
      const a = bound(a0, la);
      const b = bound(b0, lb);
      const mh = Math.exp(a);
      const ma = Math.exp(b);
      const ph = nbPmf(mh, prior.k, max(mh));
      const pa = nbPmf(ma, prior.k, max(ma));
      const d = statDists(ph, pa);
      let s = 0;
      for (const t of targets) s += (logit(clamp(statProbFast(t.spec, t.sel, t.line, ph, pa, d), 0.002, 0.998)) - logit(t.p)) ** 2;
      // Con un solo tipo de mercado (p. ej. solo el total) se respeta el reparto de los equipos.
      s += 0.3 * (a - b - Math.log(prior.h / prior.a)) ** 2;
      if (!hasTotal) s += 0.3 * (a + b - la - lb) ** 2;
      return s;
    };
    const fit = minimize(loss, [la, lb], [0.12, 0.12], 60);
    const a = bound(fit[0], la);
    const b = bound(fit[1], lb);
    // Mezcla en escala log: con datos de los equipos pesa 25 %; sin datos, casi todo el mercado.
    const w = prior.n >= 4 ? 0.75 : 0.9;
    out[name] = { ...prior, h: Math.exp(w * a + (1 - w) * Math.log(prior.h)), a: Math.exp(w * b + (1 - w) * Math.log(prior.a)), market: true };
  }
  return out;
}
