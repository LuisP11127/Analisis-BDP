// Prueba de precios: ¿la casa paga más que lo justo según las otras casas?
//
// Las cuotas de varias casas salen del comparador de Flashscore Perú. A cada
// casa se le quita su margen; la probabilidad justa es la media de las demás
// (sin contar la que se quiere apostar). Ventaja = probabilidad justa × cuota − 1.
import { clean, marketId } from './catalog.js';
import { candidateKey, isHalfLine, PRICE_GAP } from './markets.js';

export const PRICE_TEST = 'precio'; // método con el que se guarda en el historial
export const BETANO = 660; // casa que se prueba
export const REF_HOUSES = { 16: 'bet365', 43: 'Betsson', 417: '1xBet', 532: 'DoradoBet', 1249: 'Caliente' };
export const PRICE_RULES = { minEdge: 0.01, maxEdge: 0.2, minHouses: 3 };
// Dos grupos que se miden por separado (nunca se suman).
export const PRICE_GROUPS = [
  { id: 'principal', name: 'Principal', min: 1.35, max: 2.0 },
  { id: 'aparte', name: 'Aparte', min: 1.2, max: 1.35 },
];
export const PRICE_SPORTS = new Set(['football', 'basketball', 'ice-hockey', 'american-football']);
const EPS = 1e-9;
export const groupOfOdds = (o) => (o >= 1.35 - EPS && o <= 2 + EPS ? 'principal' : o >= 1.2 - EPS && o < 1.35 - EPS ? 'aparte' : null);

// ---- Mercados del comparador ----

const TYPE = { HOME_DRAW_AWAY: '1X2', HOME_AWAY: 'ML', OVER_UNDER: 'OU', ASIAN_HANDICAP: 'HCP', EUROPEAN_HANDICAP: 'HCP3', DOUBLE_CHANCE: 'DC', BOTH_TEAMS_TO_SCORE: 'BTTS', ODD_OR_EVEN: 'OE' };
const SELECTIONS = { '1X2': 3, HCP3: 3, DC: 3, ML: 2, OU: 2, HCP: 2, BTTS: 2, OE: 2 };
const PART = { FIRST_HALF: 'h1', FIRST_QUARTER: 'p1', SECOND_QUARTER: 'p2', THIRD_QUARTER: 'p3', FOURTH_QUARTER: 'p4', FIRST_PERIOD: 'p1', SECOND_PERIOD: 'p2', THIRD_PERIOD: 'p3' };

// En fútbol "partido" son los 90 minutos; en los demás, con prórroga (FULL_TIME
// es solo el tiempo reglamentario).
function scopeOf(scope, sport) {
  if (sport === 'football') return scope === 'FULL_TIME' ? 'ft' : scope === 'SECOND_HALF' ? 'h2' : scope === 'FIRST_HALF' ? 'h1' : null;
  if (scope === 'FULL_TIME_OVER_TIME') return 'ft';
  if (scope === 'FULL_TIME') return 'reg';
  return PART[scope] || null;
}

// Selección y línea (siempre la del local, como en el resto de la página). El
// empate del hándicap europeo trae la línea del local.
function selectionOf(t, x, side) {
  const v = x.handicap?.value;
  const line = v == null || v === '' ? null : Number(v);
  switch (t) {
    case 'OU': {
      const s = clean(x.selection || '');
      return (s === 'over' || s === 'under') && line != null ? { sel: s, line } : null;
    }
    case 'BTTS':
      return x.bothTeamsToScore == null ? null : { sel: x.bothTeamsToScore ? 'yes' : 'no', line: null };
    case 'OE': {
      const s = clean(x.selection || '');
      return s === 'odd' || s === 'even' ? { sel: s, line: null } : null;
    }
    default:
      break;
  }
  if (!side) return null; // sin saber quién es el local no se usan los mercados de equipo
  if (t === 'DC') return { sel: { home: '1X', away: 'X2', draw: '12' }[side], line: null };
  if (t === 'HCP' || t === 'HCP3') return line == null || (t === 'HCP' && side === 'draw') ? null : { sel: side, line: side === 'away' ? -line : line };
  return t === 'ML' && side === 'draw' ? null : { sel: side, line: null };
}

// raw: respuesta del comparador. pids: ids del local y la visita en el
// comparador (sin ellos solo se leen los mercados que no son de un equipo).
// Devuelve Map(mercado|línea -> { market, line, houses: Map(casa -> { selección: cuota }) }).
export function parseComparator(raw, sport, pids = {}) {
  const out = new Map();
  const known = Boolean(pids.home && pids.away);
  for (const m of raw?.data?.findOddsByEventId?.odds || []) {
    const t = TYPE[m.bettingType];
    const scope = t && scopeOf(m.bettingScope, sport);
    if (!scope) continue;
    if (t === 'ML' && scope !== 'ft') continue; // ganador de un tiempo: si empatan queda nula
    const market = marketId({ t, stat: 'score', scope });
    for (const x of m.odds || []) {
      const price = Number(x.value);
      if (!x.active || !(price > 1)) continue;
      const pid = x.eventParticipantId;
      const side = !known ? null : !pid ? 'draw' : pid === pids.home ? 'home' : pid === pids.away ? 'away' : null;
      const s = selectionOf(t, x, side);
      if (!s) continue;
      const line = s.line === 0 ? 0 : s.line; // sin −0
      const key = `${market}|${line ?? ''}`;
      if (!out.has(key)) out.set(key, { market, t, line, houses: new Map() });
      const { houses } = out.get(key);
      if (!houses.has(m.bookmakerId)) houses.set(m.bookmakerId, {});
      houses.get(m.bookmakerId)[s.sel] = price;
    }
  }
  return out;
}

// ---- Probabilidad justa ----

// Quita el margen con el método de potencia (p_i = q_i^k con suma 1), que
// respeta mejor a los favoritos que repartirlo parejo. En doble oportunidad
// cada resultado está en dos selecciones (suman 2) y se reparte parejo.
// null: el grupo está incompleto o sus cuotas no cuadran.
export function devig(prices, total = 1) {
  const q = prices.map((x) => 1 / x);
  const sum = q.reduce((a, b) => a + b, 0);
  if (!(sum > 0.97 * total && sum < 1.35 * total)) return null;
  if (total !== 1) return q.map((x) => Math.min(0.995, (x * total) / sum));
  let lo = 0.8;
  let hi = 1.8;
  for (let i = 0; i < 40; i++) {
    const k = (lo + hi) / 2;
    if (q.reduce((a, x) => a + x ** k, 0) > 1) lo = k;
    else hi = k;
  }
  const k = (lo + hi) / 2;
  return q.map((x) => x ** k);
}

// Probabilidad justa de cada selección según las casas de referencia:
// { selección: { p, houses } } (solo con al menos minHouses casas completas).
export function fairOf(group, { minHouses = PRICE_RULES.minHouses } = {}) {
  const n = SELECTIONS[group.t];
  const acc = {};
  let houses = 0;
  for (const [id, sels] of group.houses) {
    if (!REF_HOUSES[id]) continue;
    const names = Object.keys(sels);
    if (names.length !== n) continue;
    const p = devig(names.map((s) => sels[s]), group.t === 'DC' ? 2 : 1);
    if (!p) continue;
    houses++;
    names.forEach((s, i) => (acc[s] = (acc[s] || 0) + p[i]));
  }
  if (houses < minHouses) return null;
  return Object.fromEntries(Object.entries(acc).map(([s, x]) => [s, { p: x / houses, houses }]));
}

// ¿La apuesta puede quedar nula o a medias? (se descarta de antemano)
const canPush = (g) => (g.t === 'OU' || g.t === 'HCP') && !isHalfLine(g.line);

// ---- Apuestas con buen precio ----

// groups: de parseComparator. live: Map(clave -> cuota de Betano leída por la
// extensión); si está, manda sobre la del comparador, que puede ir atrasada.
// Devuelve { bets, seen, checked, held }: seen = opciones que el comparador
// marca con ventaja; checked = de esas, las que se pudieron comprobar en
// Betano; held = las que Betano de verdad pagaba.
export function valueBets(groups, live = null, rules = PRICE_RULES) {
  const bets = [];
  const count = { seen: 0, checked: 0, held: 0 };
  const good = (odds, p) => groupOfOdds(odds) && p * odds - 1 >= rules.minEdge && p * odds - 1 < rules.maxEdge;
  for (const g of groups.values()) {
    const own = g.houses.get(BETANO);
    if (!own || canPush(g)) continue;
    const fair = fairOf(g, rules);
    if (!fair) continue;
    for (const [sel, listed] of Object.entries(own)) {
      const f = fair[sel];
      if (!f) continue;
      const key = candidateKey(g.market, sel, g.line);
      const read = live?.get(key) ?? null;
      // Muy distinta de la del comparador: es otro mercado mal leído.
      const same = read != null && Math.abs(1 / read - 1 / listed) <= PRICE_GAP;
      const odds = same ? read : listed;
      if (good(listed, f.p)) {
        count.seen++;
        if (same) count.checked++;
        if (same && good(read, f.p)) count.held++;
      }
      if (read != null && !same) continue;
      if (!good(odds, f.p)) continue;
      bets.push({ key, market: g.market, sel, line: g.line, group: groupOfOdds(odds), odds, listed, live: same, p: f.p, houses: f.houses, edge: f.p * odds - 1 });
    }
  }
  return { bets, ...count };
}

// Una apuesta por partido y grupo: la de mayor ventaja.
export function bestBets(bets) {
  const best = new Map();
  for (const b of bets) if (!best.has(b.group) || b.edge > best.get(b.group).edge) best.set(b.group, b);
  return PRICE_GROUPS.map((g) => best.get(g.id)).filter(Boolean);
}

// Cierre: probabilidad justa y cuota de Betano de una apuesta ya jugada.
export function closingOf(groups, { market, sel, line }) {
  const g = groups.get(`${market}|${line ?? ''}`);
  const f = g && fairOf(g)?.[sel];
  return f ? { p: Math.round(f.p * 1e4) / 1e4, o: g.houses.get(BETANO)?.[sel] ?? null } : null;
}

// ---- Cuentas del seguimiento ----

// Sumas por grupo (se guardan en el resumen de cada día y se suman entre días):
// n resueltas, need suma de 1/cuota, ret y ret2 suma de la ganancia y de su
// cuadrado, edge y picks ventaja al elegirla, close y closed ventaja al cierre.
const emptySums = () => ({ n: 0, need: 0, ret: 0, ret2: 0, edge: 0, picks: 0, close: 0, closed: 0 });
export function priceSums(picks, checks = []) {
  const out = { groups: {}, noClose: 0, seen: 0, checked: 0, held: 0 };
  for (const p of picks) {
    const s = (out.groups[p.level] ||= emptySums());
    s.picks++;
    s.edge += p.p * p.odds - 1;
    if (p.close) {
      s.closed++;
      s.close += p.close.p * p.odds - 1;
    }
    if (p.status !== 'pending' && p.close === undefined) out.noClose++;
    if (p.status !== 'won' && p.status !== 'lost') continue;
    const r = p.status === 'won' ? p.odds - 1 : -1;
    s.n++;
    s.need += 1 / p.odds;
    s.ret += r;
    s.ret2 += r * r;
  }
  for (const c of checks) for (const k of ['seen', 'checked', 'held']) out[k] += c?.[k] || 0;
  return out;
}

export function addPriceSums(a, b) {
  const out = a || { groups: {}, noClose: 0, seen: 0, checked: 0, held: 0 };
  for (const k of ['noClose', 'seen', 'checked', 'held']) out[k] += b[k] || 0;
  for (const [id, s] of Object.entries(b.groups || {})) {
    const t = (out.groups[id] ||= emptySums());
    for (const k of Object.keys(t)) t[k] += s[k] || 0;
  }
  return out;
}

// Rentabilidad con su margen de error (95 %) y cuántas apuestas harían falta
// para bajarlo a ±target.
export function verdict(s, target = 0.03) {
  if (!s?.n) return null;
  const roi = s.ret / s.n;
  const sd = Math.sqrt(Math.max(0, s.ret2 / s.n - roi * roi));
  const margin = s.n >= 30 ? (1.96 * sd) / Math.sqrt(s.n) : null;
  return {
    roi,
    margin,
    need: s.need / s.n,
    state: margin == null ? 'pocas' : roi - margin > 0 ? 'gana' : roi + margin < 0 ? 'pierde' : 'dudoso',
    wanted: margin == null ? null : Math.ceil(((1.96 * sd) / target) ** 2),
  };
}
