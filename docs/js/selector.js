// Selector: de los picks de un análisis, elige los que caen en un mercado de
// una liga que viene acertando mucho (se apuestan tal cual) o muy poco (se
// apuesta la inversa). Las cifras salen de "Por deporte" del Historial, de
// cada método por separado y con todos los días desde SPORT_FROM.
//
// Dos secciones, cada una con su seguimiento por día:
//   general: tipo de mercado de la liga (Hándicap, Más/menos...)
//   lado:    lado de ese mercado (Más / Menos, Local / Visitante...)
import { familyOf, parseMarketId } from './analysis/catalog.js';
import { candidateKey, selectionLabel } from './analysis/markets.js';
import { isPushMarket } from './analysis/picks.js';
import { leagueKey } from './util.js';

export const SEL_GENERAL = 'selector';
export const SEL_LADO = 'selector_lado';
export const SELECTOR_METHODS = [SEL_GENERAL, SEL_LADO];
export const SOURCE_METHODS = ['estadistico', 'red_neuronal'];

// Reglas: mínimo de apuestas resueltas y extremos fuera de la zona de azar (40%–60%)
// usando cota de confianza de Wilson para evitar rachas pequeñas de moneda al aire.
export const RULES = { minResolved: 10, direct: 70, inverse: 30, minLower: 0.6, maxUpper: 0.4, wilsonZ: 1.0 };

// ---- Lados ----

export const SIDE_NAME = {
  over: 'Más',
  under: 'Menos',
  home: 'Local',
  draw: 'Empate',
  away: 'Visitante',
  '1X': '1X (local o empate)',
  X2: 'X2 (empate o visitante)',
  12: '12 (sin empate)',
  yes: 'Sí',
  no: 'No',
  odd: 'Impar',
  even: 'Par',
  none: 'Ninguno',
  exact: 'Exacto',
  tie: 'Empate',
  otro: 'Otros',
};
const SIDE_ORDER = Object.keys(SIDE_NAME);
export const sideRank = (k) => (SIDE_ORDER.includes(k) ? SIDE_ORDER.indexOf(k) : SIDE_ORDER.length);

// Lado de una selección: over, under, home, draw, away, 1X, X2, 12, yes, no...
// Las selecciones compuestas (marcadores, combinados) van a "otro".
export function sideKey(sel) {
  const s = String(sel ?? '');
  return Object.hasOwn(SIDE_NAME, s) && s !== 'otro' ? s : 'otro';
}

// La apuesta contraria exacta:
// - Mercados binarios (OU, HCP, ML, BTTS, OE, OT, PL): más ↔ menos, local ↔ visitante, sí ↔ no, par ↔ impar.
// - En 1X2 (3 vías), el complemento matemático es Doble Oportunidad (home → X2, away → 1X, draw → 12).
// - En doble oportunidad, el resultado que queda fuera (1X → away, X2 → home, 12 → draw).
// - En 3 vías con línea (HCP3, OU3) no existe mercado binario complementario → null.
const SWAP_2WAY = { over: 'under', under: 'over', yes: 'no', no: 'yes', home: 'away', away: 'home', odd: 'even', even: 'odd' };
const DC_OUT = { '1X': 'away', X2: 'home', 12: 'draw' };
const OUT_1X2 = { home: 'X2', away: '1X', draw: '12' };
const withType = (market, t) => String(market).replace(/^[A-Z0-9]+/, t);

export function inverseOf(market, sel, line) {
  const spec = parseMarketId(market);
  if (!spec) return null;
  const s = String(sel);
  if (spec.t === 'HCP3' || spec.t === 'OU3') return null;
  if (spec.t === '1X2') return OUT_1X2[s] ? { market: withType(market, 'DC'), sel: OUT_1X2[s], line: null } : null;
  if (spec.t === 'DC' && DC_OUT[s]) return { market: withType(market, '1X2'), sel: DC_OUT[s], line: null };
  if (SWAP_2WAY[s]) return { market, sel: SWAP_2WAY[s], line };
  return null;
}

// ---- Reglas ----

const pct = (st) => (st && st.won + st.lost ? Math.round((st.won / (st.won + st.lost)) * 100) : null);

export function wilsonBounds(won, n, z = RULES.wilsonZ) {
  if (!n) return [0, 1];
  const p = won / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = p + z2 / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [(center - spread) / denom, (center + spread) / denom];
}

// 'directa' | 'inversa' | null con las cifras de un mercado (o lado).
// Exige tanto el porcentaje extremo como que el intervalo de Wilson salga de la zona de azar (40%–60%).
export function ruleFor(st) {
  const n = st ? st.won + st.lost : 0;
  if (n < RULES.minResolved) return null;
  const p = pct(st);
  const [lo, hi] = wilsonBounds(st.won, n);
  if (p >= RULES.direct && lo >= RULES.minLower) return 'directa';
  if (p <= RULES.inverse && hi <= RULES.maxUpper) return 'inversa';
  return null;
}

const statsInfo = (st) => ({ hit: pct(st), n: st.won + st.lost });

// Mercados y lados que hoy cumplen la regla, por método (para mostrarlos).
export function qualifying(methodTotals) {
  const out = [];
  for (const method of SOURCE_METHODS) {
    const m = methodTotals?.[method];
    if (!m) continue;
    for (const [sport, leagues] of Object.entries(m.bySportLeagueMarket || {}))
      for (const [league, fams] of Object.entries(leagues))
        for (const [family, st] of Object.entries(fams)) {
          const rule = ruleFor(st);
          if (rule) out.push({ section: SEL_GENERAL, method, sport, league, family, side: null, rule, ...statsInfo(st) });
          for (const [side, sst] of Object.entries(m.bySportLeagueSide?.[sport]?.[league]?.[family] || {})) {
            const r2 = ruleFor(sst);
            if (r2) out.push({ section: SEL_LADO, method, sport, league, family, side, rule: r2, ...statsInfo(sst) });
          }
        }
  }
  return out;
}

// ---- Selector de un análisis ----

// Picks que pueden entrar: todos los picks válidos por nivel sin excluir los de valor positivo
// y evitando líneas con posible apuesta nula.
export const eligible = (p, settings) => Boolean(p) && (!settings?.excludePushMarkets || !isPushMarket(p));

const names = (ev) => ({ home: { name: ev?.home || 'Local' }, away: { name: ev?.away || 'Visitante' }, sport: ev?.sport });

// La apuesta a hacer: la del pick o su inversa (con su cuota si el análisis la tiene).
function betOf(p, rule, result) {
  if (rule === 'directa') return { key: p.key, market: p.market, sel: p.sel, line: p.line, label: p.label, odds: p.best?.price ?? p.odds ?? null, source: p.best?.source ?? p.source ?? null };
  const inv = inverseOf(p.market, p.sel, p.line);
  if (!inv) return null;
  const key = candidateKey(inv.market, inv.sel, inv.line);
  const c = (result.candidates || []).find((x) => x.eventId === p.eventId && x.key === key);
  const ev = result.events?.[p.eventId];
  return {
    key,
    ...inv,
    label: c?.label || selectionLabel({ ...inv }, names(ev)),
    odds: c?.best?.price ?? null,
    source: c?.best?.source ?? null,
  };
}

// Retorno esperado mínimo con la frecuencia histórica suavizada (Laplace) cuando hay cuota conocida.
function viableReturn(st, rule, odds) {
  if (!Number.isFinite(odds)) return true;
  const n = st.won + st.lost;
  const pPost = ((rule === 'inversa' ? st.lost : st.won) + 1) / (n + 2);
  return pPost * odds >= 0.92;
}

// results: { estadistico, red_neuronal } (los del análisis recién hecho).
// methodTotals: totales de "Por deporte" por método. Devuelve las dos secciones;
// si los dos métodos dan la misma apuesta, sale una vez con los dos.
export function buildSelector(results, methodTotals, settings) {
  const out = { [SEL_GENERAL]: new Map(), [SEL_LADO]: new Map() };
  let base = null;
  const used = [];
  for (const method of SOURCE_METHODS) {
    const result = results?.[method];
    if (!result) continue;
    base ||= result;
    used.push(method);
    const m = methodTotals?.[method];
    for (const p of result.picks || []) {
      if (!eligible(p, settings)) continue;
      const ev = result.events?.[p.eventId];
      const sport = p.sport || 'otro';
      const league = leagueKey(ev);
      const family = familyOf(parseMarketId(p.market));
      const side = sideKey(p.sel);
      const sections = [
        [SEL_GENERAL, m?.bySportLeagueMarket?.[sport]?.[league]?.[family]],
        [SEL_LADO, m?.bySportLeagueSide?.[sport]?.[league]?.[family]?.[side]],
      ];
      for (const [section, st] of sections) {
        const rule = ruleFor(st);
        if (!rule) continue;
        const bet = betOf(p, rule, result);
        if (!bet || (settings?.excludePushMarkets && isPushMarket({ ...bet, sport }))) continue;
        if (!viableReturn(st, rule, bet.odds)) continue;
        const id = `${p.eventId}|${bet.key}`;
        const prev = out[section].get(id);
        const why = { method, hit: pct(st), n: st.won + st.lost };
        if (prev) {
          if (!prev.methods.includes(method)) prev.methods.push(method);
          prev.rules.push(why);
          continue;
        }
        out[section].set(id, {
          eventId: p.eventId,
          sport,
          start: p.start,
          match: ev ? `${ev.home} vs ${ev.away}` : '',
          url: ev?.url || null,
          ...(ev?.fsId ? { fsId: ev.fsId } : {}),
          league,
          family,
          side,
          inverse: rule === 'inversa',
          // El pick tal como lo dio el análisis.
          orig: { key: p.key, market: p.market, sel: p.sel, line: p.line, label: p.label, odds: p.best?.price ?? p.odds ?? null, level: p.level, p: p.p },
          ...bet,
          level: p.level,
          p: rule === 'inversa' ? 1 - p.p : p.p,
          methods: [method],
          rules: [why],
          status: 'pending',
          score: null,
        });
      }
    }
  }
  const sorted = (map) => [...map.values()].sort((a, b) => a.start - b.start || a.match.localeCompare(b.match));
  return base ? { created: base.created, date: base.date, run: base.run, methods: used, events: base.events, [SEL_GENERAL]: sorted(out[SEL_GENERAL]), [SEL_LADO]: sorted(out[SEL_LADO]) } : null;
}

// Las dos secciones como análisis del día (para guardarlas en el historial).
export function selectorAnalyses(sel) {
  if (!sel) return [];
  const stamp = sel.created.replace(/\D/g, '').slice(0, 14);
  return SELECTOR_METHODS.filter((method) => sel[method].length).map((method) => {
    const used = new Set(sel[method].map((p) => String(p.eventId)));
    return {
      id: `${method === SEL_GENERAL ? 'sel' : 'sel-lado'}-${stamp}`,
      method,
      created: sel.created,
      run: sel.run,
      date: sel.date,
      rules: { ...RULES },
      events: Object.fromEntries(Object.entries(sel.events || {}).filter(([id]) => used.has(String(id)))),
      picks: sel[method],
      combos: [],
    };
  });
}
