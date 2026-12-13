// Niveles de confianza y combinadas.
import { groupBy } from '../util.js';
import { parseMarketId } from './catalog.js';
import { isHalfLine } from './markets.js';

export const LEVELS = [
  { id: 'alta', name: 'Alta' },
  { id: 'moderada_alta', name: 'Moderada-alta' },
  { id: 'moderada', name: 'Moderada' },
];

// Grupos de mercados que se pueden activar o desactivar en los ajustes.
// family: la de catalog.familyOf (resultado, total, periodo, corners...).
export const MARKET_GROUPS = [
  { id: 'principales', name: 'Resultado, total, hándicap y ambos marcan' },
  { id: 'periodos', name: 'Mitades, cuartos, periodos, sets y entradas' },
  { id: 'estadisticas', name: 'Córners, tarjetas, tiros, faltas y otras estadísticas' },
  { id: 'marcador', name: 'Marcador exacto y margen de victoria' },
  { id: 'combinados', name: 'Combinados de la casa (descanso/final, resultado y total…)' },
  { id: 'otros', name: 'Otros (primer gol, par/impar, prórroga, carrera a…)' },
  { id: 'jugadores', name: 'Jugadores de básquet (puntos, rebotes, asistencias, triples…)' },
];
const MAIN = new Set(['resultado', 'total', 'handicap', 'ambos', 'games', 'sets', 'legs', 'maps', 'rounds', 'frames']);
export function marketGroupOf(family) {
  if (!family || MAIN.has(family)) return 'principales';
  if (family === 'periodo') return 'periodos';
  if (family === 'marcador' || family === 'margen') return 'marcador';
  if (family === 'combinado') return 'combinados';
  if (family === 'otro') return 'otros';
  if (family === 'jugador') return 'jugadores';
  return 'estadisticas';
}
const allowedGroup = (c, s) => !s.marketGroups || s.marketGroups.includes(marketGroupOf(c.family));

const DRAW_REG_SPORTS = new Set(['football', 'futsal', 'handball', 'rugby', 'waterpolo']);

// ¿El mercado puede terminar nulo o medio ganado/perdido (líneas enteras o .25/.75, o DNB en fútbol)?
export function isPushMarket(c) {
  const m = c.market || (c.key ? String(c.key).split('|')[0] : '');
  const spec = parseMarketId(m);
  if (!spec) return false;
  const line = c.line !== undefined ? c.line : c.key ? (c.key.split('|')[2] === '' ? null : Number(c.key.split('|')[2])) : null;
  if ((spec.t === 'OU' || spec.t === 'HCP' || spec.t === 'PL') && line != null && Number.isFinite(Number(line)) && !isHalfLine(Number(line))) return true;
  if (spec.t === 'ML' && c.sport && DRAW_REG_SPORTS.has(c.sport)) return true;
  return false;
}

export const DEFAULT_SETTINGS = {
  alta: 0.8, // probabilidad mínima para "alta"
  moderadaAlta: 0.7,
  moderada: 0.6,
  useOddsBand: true, // acotar los picks al rango óptimo de cuotas (opcional en Ajustes)
  minOdds: 1.35, // cuota mínima de cada pick (1.15 si se desactiva el rango)
  maxOdds: 1.75, // cuota máxima cuando el rango opcional está activo
  excludePushMarkets: true, // excluir líneas con posible nula o media apuesta (2.0, 2.25, DNB...)
  comboTargets: [5, 10], // cuota mínima de cada combinada
  comboMinProb: 0.7, // probabilidad mínima de cada selección de una combinada
  comboMaxLegs: 8,
  marketGroups: MARKET_GROUPS.map((g) => g.id), // mercados que pueden salir en picks y combinadas
  marketGroupsVersion: 2, // 2: grupo "jugadores" (se activa solo en los ajustes guardados antes)
  oddsBandVersion: 1, // 1: activa la banda 1.35–1.75 y sin nulas en ajustes previos
  betanoAllMarkets: true, // pedir a Betano todos los mercados de cada partido (más lento)
};

export const BOOKMAKERS = { apuestatotal: 'Apuesta Total', betano: 'Betano', sofascore: 'Sofascore (referencia)' };

export function levelOf(p, s = DEFAULT_SETTINGS) {
  if (p >= s.alta) return 'alta';
  if (p >= s.moderadaAlta) return 'moderada_alta';
  if (p >= s.moderada) return 'moderada';
  return null;
}

const levelRank = (id) => LEVELS.findIndex((l) => l.id === id);

// Cuotas permitidas para un pick según si el rango opcional está activo o no.
export function inOddsRange(price, s = DEFAULT_SETTINGS) {
  if (s.useOddsBand === false) return price >= 1.15;
  const min = s.minOdds ?? DEFAULT_SETTINGS.minOdds;
  const max = Number.isFinite(s.maxOdds) && s.maxOdds > 1 ? s.maxOdds : Infinity;
  return price >= min && price <= max;
}

// Probabilidad del mercado para los filtros: la exacta (grupo completo de la
// casa, sin margen) o, si no hay, la aproximada (grupo incompleto: marcador
// exacto, combinados, líneas de un solo lado).
const marketProb = (c) => c.pMarket ?? c.pMarketLoose ?? null;

// Probabilidad conservadora (descuenta la discrepancia modelo-mercado) para
// evitar la "maldición del optimizador". Con el rango de cuotas activo,
// además se excluye la zona de moneda al aire (mercado por debajo de ~55 %);
// sin el rango se aceptan cuotas altas (mercado bajo), solo con el descuento.
// null: la selección no puede ser pick.
export function conservativeProb(c, s = DEFAULT_SETTINGS) {
  const pm = marketProb(c);
  if (pm == null) return c.p;
  if (s.useOddsBand !== false) {
    const statBacked = (c.family === 'cards' || c.family === 'corners' || c.family === 'jugador') && (c.quality ?? 0) >= 0.35;
    if (pm < (statBacked ? 0.52 : 0.55)) return null;
  }
  return c.p - 0.25 * Math.abs(c.p - pm);
}

// Por cada partido y nivel, elige la mejor selección calibrada (evitando
// sobreestimaciones frente al mercado y líneas nulas si así se configuró).
// Los mercados de jugador van aparte: un partido puede dar un pick del partido y otro de jugador.
// El pick guarda la probabilidad con la que se decidió su nivel (p) y la del
// análisis sin descontar (pRaw).
export function selectPicks(candidates, s = DEFAULT_SETTINGS) {
  const picks = [];
  const valid = [];
  for (const c of candidates) {
    if (!c.best || !allowedGroup(c, s)) continue;
    if (!inOddsRange(c.best.price, s)) continue;
    if (s.excludePushMarkets && isPushMarket(c)) continue;
    const pCons = conservativeProb(c, s);
    if (pCons == null) continue;
    const known = marketProb(c) != null;
    // Evita cuotas con margen abusivo cuando conocemos la probabilidad de mercado.
    if (known && pCons * c.best.price < 0.94) continue;
    const pLevel = known ? Math.min(c.p, pCons + 0.02) : c.p;
    const lvl = levelOf(pLevel, s);
    if (lvl) valid.push({ c, pCons, pLevel, lvl, known });
  }
  for (const list of groupBy(valid, ({ c }) => `${c.eventId}|${c.family === 'jugador' ? 'jugador' : 'partido'}`).values()) {
    for (const level of LEVELS) {
      const inLevel = list.filter(({ lvl }) => lvl === level.id);
      if (!inLevel.length) continue;
      const score = ({ c, pCons, known }) => (known ? pCons * c.best.price - 1 + 0.25 * (pCons - 0.6) : c.p * c.best.price);
      const { c: best, pLevel } = inLevel.reduce((a, b) => (score(b) > score(a) ? b : a));
      const p = Math.round(pLevel * 10000) / 10000;
      picks.push({ ...best, pRaw: best.p, p, ev: p * best.best.price - 1, level: level.id });
    }
  }
  return picks.sort((a, b) => levelRank(a.level) - levelRank(b.level) || b.p - a.p);
}

// Combinación de selecciones (máximo una por partido) que alcanza la cuota
// `target` con la mayor probabilidad conjunta. Mochila en escala logarítmica:
// coste = -log(p), peso = log(cuota) redondeado hacia abajo, así la cuota
// real nunca queda por debajo del objetivo.
export function bestCombo(options, target, maxLegs = 8) {
  const STEP = 0.002;
  const T = Math.ceil(Math.log(target) / STEP);
  // En cada partido solo sirven las opciones que no tienen otra con más cuota y
  // más probabilidad a la vez (las demás nunca se eligen): menos cuentas.
  const pareto = (g) => {
    const sorted = g.slice().sort((x, y) => y.price - x.price || y.p - x.p);
    let bestP = -Infinity;
    return sorted.filter((o) => (o.p > bestP ? ((bestP = o.p), true) : false));
  };
  const groups = [...groupBy(options, (o) => o.eventId).values()].map(pareto);
  const width = T + 1;
  let dp = new Float64Array((maxLegs + 1) * width).fill(Infinity);
  dp[0] = 0;
  const trace = [];
  for (const g of groups) {
    const next = dp.slice();
    const chosen = new Int16Array(dp.length).fill(-1);
    const from = new Int32Array(dp.length).fill(-1);
    for (let l = 0; l < maxLegs; l++) {
      for (let w = 0; w <= T; w++) {
        const cost = dp[l * width + w];
        if (cost === Infinity) continue;
        g.forEach((o, oi) => {
          const w2 = Math.min(T, w + Math.floor(Math.log(o.price) / STEP));
          const c2 = cost - Math.log(o.p);
          const idx = (l + 1) * width + w2;
          if (c2 < next[idx]) {
            next[idx] = c2;
            chosen[idx] = oi;
            from[idx] = l * width + w;
          }
        });
      }
    }
    trace.push({ g, chosen, from });
    dp = next;
  }
  let end = -1;
  for (let l = 1; l <= maxLegs; l++) {
    const idx = l * width + T;
    if (dp[idx] < Infinity && (end < 0 || dp[idx] < dp[end])) end = idx;
  }
  if (end < 0) return null;
  const legs = [];
  let idx = end;
  for (let gi = trace.length - 1; gi >= 0 && idx > 0; gi--) {
    const { g, chosen, from } = trace[gi];
    if (chosen[idx] >= 0) {
      legs.push(g[chosen[idx]]);
      idx = from[idx];
    }
  }
  return legs.reverse();
}

// Combinadas por casa de apuestas (una combinada se juega en una sola casa).
// Para cada cuota objetivo se dan hasta dos alternativas con partidos distintos.
export function buildCombos(candidates, s = DEFAULT_SETTINGS, sources = ['apuestatotal', 'betano']) {
  const combos = [];
  const seen = new Set();
  const minLegOdds = Math.min(s.minOdds ?? 1.15, 1.18);
  for (const source of sources) {
    const options = candidates
      .filter((c) => c.p >= s.comboMinProb && c.prices?.[source] >= minLegOdds && allowedGroup(c, s) && (!s.excludePushMarkets || !isPushMarket(c)) && (marketProb(c) == null || marketProb(c) >= 0.55))
      .map((c) => ({ key: c.key, eventId: c.eventId, p: c.p, price: c.prices[source] }));
    for (const target of s.comboTargets) {
      const used = new Set();
      for (let alt = 0; alt < 2; alt++) {
        const legs = bestCombo(
          options.filter((o) => !used.has(o.eventId)),
          target,
          s.comboMaxLegs,
        );
        if (!legs || legs.length < 2) break;
        legs.forEach((o) => used.add(o.eventId));
        const id = `${source}:${legs.map((o) => o.key + '@' + o.eventId).sort().join(',')}`;
        if (seen.has(id)) continue;
        seen.add(id);
        combos.push({
          id: `c${combos.length + 1}`,
          source,
          target,
          legs: legs.map((o) => ({ key: o.key, eventId: o.eventId, price: o.price, p: o.p })),
          odds: legs.reduce((x, o) => x * o.price, 1),
          p: legs.reduce((x, o) => x * o.p, 1),
        });
      }
    }
  }
  return combos.sort((a, b) => a.target - b.target || b.p - a.p);
}
