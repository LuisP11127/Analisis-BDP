// Historial de apuestas, liquidación con los resultados (Sofascore vía la
// extensión o los publicados por GitHub Actions) y entrenamiento de la red
// neuronal.
//
// Archivos (dentro de docs/ en GitHub o en el navegador):
//   data/historial/index.json         resumen por día
//   data/historial/AAAA-MM-DD.json    análisis del día con sus picks y combinadas
//   data/entrenamiento/AAAA-MM.json   selecciones analizadas + resultado real (para la red)
//   data/modelo/red-neuronal.json     pesos de la red neuronal
import * as bets from './bets.js';
import * as ext from './ext.js';
import * as provider from './provider.js';
import * as store from './storage.js';
import { addDays, groupBy, leagueKey, limaDateOf, limaToday } from './util.js';
import { FEATURE_VERSION, FEATURES, upgradeFeatures } from './analysis/features.js';
import { settle } from './analysis/markets.js';
import { familyOf, parseMarketId } from './analysis/catalog.js';
import { comboOdds, comboStatus, profitOf } from './analysis/outcomes.js';
import { mergeRecords, recordFromSofascore } from './analysis/records.js';
import { flashscoreRecords } from './flashscore-link.js';
import { boxesFor } from './analysis/players.js';
import { BLEND_VERSION, Corrector, isResult, MIN_NEW_ROWS } from './analysis/neural.js';
import { LEVELS } from './analysis/picks.js';
import { addPriceSums, priceSums, PRICE_TEST } from './analysis/fairprice.js';
import { lacksClosing, readClosings, withoutRepeats } from './price-test.js';
import { SELECTOR_METHODS, SEL_GENERAL, SEL_LADO, sideKey } from './selector.js';

export { leagueKey };

export const INDEX = 'data/historial/index.json';
export const MODEL = 'data/modelo/red-neuronal.json';
export const dayPath = (date) => `data/historial/${date}.json`;
export const rowsPath = (month) => `data/entrenamiento/${month}.json`;

export const RANDOM = 'aleatorio'; // random bets: picks sorteados de los otros análisis
const METHOD_NAME = { estadistico: 'estadístico', red_neuronal: 'red neuronal', [RANDOM]: 'random bets', [SEL_GENERAL]: 'selector general', [SEL_LADO]: 'selector por lado', [PRICE_TEST]: 'prueba de precios' };
// Métodos que no se suman al total: repiten picks de los análisis o, como la
// prueba de precios, se siguen aparte.
export const DERIVED = new Set([RANDOM, ...SELECTOR_METHODS, PRICE_TEST]);
// Resúmenes por método; los de otra versión se recalculan desde el archivo de
// cada día (3: repara resúmenes pisados con una copia vieja de GitHub).
const SUMMARY_VERSION = 8; // 5: por deporte y tipo de mercado; 6: por liga; 7: por liga y mercado dentro de cada deporte; 8: lados de cada mercado y selector
const GRACE_MS = 2.5 * 3600000; // se consulta el resultado 2,5 h después del inicio
const CANCEL_FINAL_MS = 48 * 3600000; // aplazado/cancelado: nula tras 48 h
const NO_DATA_MS = 96 * 3600000; // terminado sin los datos de esa apuesta (p. ej. córners): nula tras 4 días

// ---- Guardar un análisis ----

function storedLeg(c, events) {
  return {
    key: c.key,
    eventId: c.eventId,
    sport: c.sport,
    start: c.start,
    match: events[c.eventId] ? `${events[c.eventId].home} vs ${events[c.eventId].away}` : '',
    url: events[c.eventId]?.url || null,
    ...(events[c.eventId]?.fsId ? { fsId: events[c.eventId].fsId } : {}),
    market: c.market,
    sel: c.sel,
    line: c.line,
    label: c.label,
    status: 'pending',
  };
}

export function compactAnalysis(result) {
  const byKey = new Map(result.candidates.map((c) => [`${c.eventId}|${c.key}`, c]));
  return {
    id: result.id,
    method: result.method,
    created: result.created,
    run: result.run || result.created,
    date: result.date,
    settings: result.settings,
    network: result.network,
    sources: result.sources,
    events: result.events,
    picks: result.picks.map((c) => ({
      ...storedLeg(c, result.events),
      level: c.level,
      p: c.p,
      ...(c.pRaw != null && c.pRaw !== c.p ? { pRaw: c.pRaw } : {}),
      pBase: c.pBase,
      odds: c.best.price,
      source: c.best.source,
      reference: Boolean(c.best.reference),
      prices: c.prices,
      factors: c.factors,
      score: null,
    })),
    combos: result.combos.map((k) => ({
      id: k.id,
      source: k.source,
      target: k.target,
      odds: k.odds,
      p: k.p,
      status: 'pending',
      legs: k.legs.map((leg) => ({ ...storedLeg(byKey.get(`${leg.eventId}|${leg.key}`), result.events), price: leg.price, p: leg.p })),
    })),
  };
}

// Filas para la red: por partido, las selecciones entre 25 % y 97 % (incluye
// tanto directos como sus lados contrarios para aprender también en inversas), hasta 60.
const ROWS_PER_EVENT = 60;
function rowCandidates(candidates) {
  const out = [];
  for (const list of groupBy(candidates, (c) => c.eventId).values()) {
    const useful = list.filter((c) => c.pBase >= 0.25 && c.pBase <= 0.97);
    out.push(...(useful.length > ROWS_PER_EVENT ? useful.sort((a, b) => b.pBase - a.pBase).slice(0, ROWS_PER_EVENT) : useful));
  }
  return out;
}

export function trainingRows(result) {
  return rowCandidates(result.candidates).map((c) => ({
    key: `${c.eventId}|${c.key}`,
    date: result.date,
    eventId: c.eventId,
    url: result.events[c.eventId]?.url || null,
    sport: c.sport,
    start: c.start,
    market: c.market,
    sel: c.sel,
    line: c.line,
    x: c.x,
    pBase: Math.round(c.pBase * 1e4) / 1e4,
    odds: c.best.price,
    fv: FEATURE_VERSION,
    bv: BLEND_VERSION,
    y: null,
  }));
}

// Archivo de filas de un mes. Si existe pero no trae la lista de filas (lectura
// incompleta), se corta: guardar encima borraría los resultados ya aprendidos.
async function readRows(month, { fresh = false } = {}) {
  const file = await store.read(rowsPath(month), { fresh });
  if (file && !Array.isArray(file.rows)) throw new Error(`No se pudo leer bien ${rowsPath(month)}; no se guardó nada para no perder datos`);
  return file;
}

function mergeRows(oldRows = [], newRows = []) {
  const map = new Map(oldRows.map((r) => [r.key, r]));
  for (const r of newRows) {
    const old = map.get(r.key);
    map.set(r.key, old && old.y != null ? { ...r, y: old.y } : r);
  }
  return [...map.values()];
}

// Guarda uno o varios análisis del mismo día (p. ej. estadístico y red
// neuronal hechos juntos) con un solo cambio por archivo.
// extra: análisis ya armados del mismo día (las dos secciones del selector).
export async function saveAnalysis(input, { extra = [] } = {}) {
  const results = (Array.isArray(input) ? input : [input]).filter(Boolean);
  if (!results.length) return null;
  const { date } = results[0];
  const stored = [...results.map(compactAnalysis), ...extra.filter((a) => a.date === date)];
  const ids = new Set(stored.map((a) => a.id));
  const day = (await store.read(dayPath(date), { fresh: true })) || { date, analyses: [] };
  day.analyses = day.analyses.filter((a) => !ids.has(a.id)).concat(stored.map((a) => (a.method === PRICE_TEST ? withoutRepeats(a, day) : a)));
  const names = stored.map((r) => METHOD_NAME[r.method]).join(', ').replace(/, ([^,]*)$/, ' y $1');
  await store.write(dayPath(date), day, `Historial: análisis ${names} del ${date}`);

  for (const [month, rows] of groupBy(results.flatMap(trainingRows), (r) => r.date.slice(0, 7))) {
    const file = (await readRows(month, { fresh: true })) || { rows: [] };
    file.rows = mergeRows(file.rows, rows);
    await store.write(rowsPath(month), file, `Entrenamiento: selecciones del ${date}`);
  }
  await refreshIndex([day]);
  return day;
}

// ---- Resúmenes ----

const emptyStats = () => ({ n: 0, won: 0, lost: 0, void: 0, pending: 0, profit: 0, staked: 0 });

// Medias apuestas (líneas asiáticas .25/.75): cuentan como acierto o fallo y
// la ganancia es la mitad.
function addResult(stats, status, odds) {
  stats.n++;
  if (status === 'won' || status === 'half_won') stats.won++;
  else if (status === 'lost' || status === 'half_lost') stats.lost++;
  else if (status === 'void') stats.void++;
  else {
    stats.pending++;
    return;
  }
  // Sin cuota (p. ej. una inversa que la casa no ofrecía) cuenta el acierto, no la ganancia.
  if (status !== 'void' && Number.isFinite(odds)) {
    stats.profit += profitOf(status, odds);
    stats.staked++;
  }
}

// ¿La apuesta necesita más que el marcador final (periodos, estadísticas, minutos)?
export function needsRecord(market) {
  const spec = parseMarketId(market);
  if (!spec) return false;
  if (['AND', 'OR'].includes(spec.t)) return true;
  return spec.stat !== 'score' || !['ft', 'reg'].includes(spec.scope) || !['1X2', 'ML', 'DC', 'OU', 'BTTS', 'HCP', 'CS', 'MRG', 'OE', 'CNT'].includes(spec.t);
}

const comboKey = (k) => `${k.source}|${k.legs.map((l) => `${l.eventId}|${l.key}`).sort().join(',')}`;

// Picks y combinadas de cada método sin repetir: si el mismo pick sale en
// varios análisis del día, cuenta una sola vez (el del análisis más reciente).
export function latestByMethod(day) {
  const out = new Map(); // método -> { picks: Map, combos: Map }
  const list = (day.analyses || []).slice().sort((a, b) => String(a.created).localeCompare(String(b.created)));
  for (const a of list) {
    if (!out.has(a.method)) out.set(a.method, { picks: new Map(), combos: new Map() });
    const m = out.get(a.method);
    for (const p of a.picks) m.picks.set(`${p.eventId}|${p.key}`, p);
    for (const k of a.combos || []) m.combos.set(comboKey(k), k);
  }
  return out;
}

const methodStats = () => ({ ...emptyStats(), byLevel: {}, combos: emptyStats(), bySport: {}, byMarket: {}, bySportMarket: {}, bySportLeague: {}, bySportLeagueMarket: {}, bySportLeagueSide: {} });
// Tipo de mercado de un pick (resultado, total, hándicap, córners...).
export const marketType = (market) => familyOf(parseMarketId(market));

// Resumen de un día: por método (methods) y la suma de los análisis. Las random
// bets y el selector repiten picks de los otros análisis: no se suman dos veces, pero sus
// pendientes cuentan para liquidarlas.

export function daySummary(day) {
  const events = {};
  for (const a of day.analyses || []) Object.assign(events, a.events || {});
  const out = { ...emptyStats(), v: SUMMARY_VERSION, byLevel: {}, byMethod: {}, combos: emptyStats(), methods: {} };
  let derivedPending = 0;
  for (const [method, { picks, combos }] of latestByMethod(day)) {
    const m = (out.methods[method] = methodStats());
    const inSum = !DERIVED.has(method);
    for (const p of picks.values()) {
      addResult(m, p.status, p.odds);
      addResult((m.byLevel[p.level] ||= emptyStats()), p.status, p.odds);
      addResult((m.bySport[p.sport || 'otro'] ||= emptyStats()), p.status, p.odds);
      addResult((m.byMarket[marketType(p.market)] ||= emptyStats()), p.status, p.odds);
      addResult(((m.bySportMarket[p.sport || 'otro'] ||= {})[marketType(p.market)] ||= emptyStats()), p.status, p.odds);
      const lk = leagueKey(events[p.eventId]);
      addResult(((m.bySportLeague[p.sport || 'otro'] ||= {})[lk] ||= emptyStats()), p.status, p.odds);
      addResult((((m.bySportLeagueMarket[p.sport || 'otro'] ||= {})[lk] ||= {})[marketType(p.market)] ||= emptyStats()), p.status, p.odds);
      // Selector: apuestas directas e inversas por separado.
      if (SELECTOR_METHODS.includes(method)) addResult(((m.byKind ||= {})[p.inverse ? 'inversa' : 'directa'] ||= emptyStats()), p.status, p.odds);
      addResult(((((m.bySportLeagueSide[p.sport || 'otro'] ||= {})[lk] ||= {})[marketType(p.market)] ||= {})[sideKey(p.sel)] ||= emptyStats()), p.status, p.odds);
      if (inSum) {
        addResult(out, p.status, p.odds);
        addResult((out.byLevel[p.level] ||= emptyStats()), p.status, p.odds);
      } else if (p.status === 'pending') derivedPending++;
    }
    for (const k of combos.values()) {
      addResult(m.combos, k.status, k.odds);
      if (inSum) addResult(out.combos, k.status, k.odds);
    }
    if (method === PRICE_TEST) m.price = priceSums([...picks.values()], day.analyses.filter((a) => a.method === PRICE_TEST).map((a) => a.check));
    const { byLevel: _levels, combos: _combos, bySport: _sports, byMarket: _markets, bySportMarket: _sm, bySportLeague: _sl, bySportLeagueMarket: _slm, bySportLeagueSide: _sls, byKind: _kind, price: _price, ...plain } = m;
    out.byMethod[method] = plain;
  }
  out.pendingAll = out.pending + out.combos.pending + derivedPending;
  return out;
}

// Recalcula los resúmenes de versiones anteriores desde el archivo de cada día.
async function upgradeIndex(index) {
  let changed = false;
  for (const date of Object.keys(index.days || {})) {
    if (index.days[date].v === SUMMARY_VERSION) continue;
    const day = await store.read(dayPath(date), { fresh: true });
    if (!day) continue;
    index.days[date] = daySummary(day);
    changed = true;
  }
  return changed;
}

// fresh: la última versión de GitHub (siempre que se va a volver a guardar:
// justo después de un guardado, GitHub puede devolver unos segundos la copia
// anterior y se perderían los resultados recién guardados).
export async function loadIndex({ upgrade = false, fresh = upgrade } = {}) {
  const index = (await store.read(INDEX, { fresh })) || { days: {}, updated: null };
  if (upgrade && (await upgradeIndex(index)) && store.canWrite()) {
    index.updated = new Date().toISOString();
    await store.write(INDEX, index, 'Historial: resumen por método').catch(() => {});
  }
  return index;
}

async function refreshIndex(days) {
  const index = await loadIndex({ fresh: true });
  await upgradeIndex(index);
  for (const day of days) index.days[day.date] = daySummary(day);
  index.updated = new Date().toISOString();
  await store.write(INDEX, index, 'Historial: actualizar resumen');
  return index;
}

// Totales de todos los días: por método (con sus niveles y combinadas) y en conjunto.
export function totals(index) {
  const out = { all: emptyStats(), byLevel: {}, byMethod: {}, combos: emptyStats(), methods: {} };
  const add = (a, b) => {
    for (const k of Object.keys(emptyStats())) a[k] += b[k] || 0;
  };
  for (const s of Object.values(index.days || {})) {
    add(out.all, s);
    add(out.combos, s.combos || {});
    for (const [k, v] of Object.entries(s.byLevel || {})) add((out.byLevel[k] ||= emptyStats()), v);
    for (const [k, v] of Object.entries(s.byMethod || {})) add((out.byMethod[k] ||= emptyStats()), v);
    for (const [method, m] of Object.entries(s.methods || {})) {
      const t = (out.methods[method] ||= methodStats());
      add(t, m);
      add(t.combos, m.combos || {});
      if (m.price) t.price = addPriceSums(t.price, m.price);
      for (const [k, v] of Object.entries(m.byLevel || {})) add((t.byLevel[k] ||= emptyStats()), v);
      for (const [k, v] of Object.entries(m.byKind || {})) add(((t.byKind ||= {})[k] ||= emptyStats()), v);
      for (const [k, v] of Object.entries(m.bySport || {})) add((t.bySport[k] ||= emptyStats()), v);
      for (const [k, v] of Object.entries(m.byMarket || {})) add((t.byMarket[k] ||= emptyStats()), v);
      for (const [sp, fams] of Object.entries(m.bySportMarket || {})) for (const [k, v] of Object.entries(fams)) add(((t.bySportMarket[sp] ||= {})[k] ||= emptyStats()), v);
      for (const [sp, ls] of Object.entries(m.bySportLeague || {})) for (const [k, v] of Object.entries(ls)) add(((t.bySportLeague[sp] ||= {})[k] ||= emptyStats()), v);
      for (const [sp, ls] of Object.entries(m.bySportLeagueMarket || {}))
        for (const [lg, fams] of Object.entries(ls)) for (const [k, v] of Object.entries(fams)) add((((t.bySportLeagueMarket[sp] ||= {})[lg] ||= {})[k] ||= emptyStats()), v);
      for (const [sp, ls] of Object.entries(m.bySportLeagueSide || {}))
        for (const [lg, fams] of Object.entries(ls))
          for (const [k, sides] of Object.entries(fams)) for (const [sd, v] of Object.entries(sides)) add(((((t.bySportLeagueSide[sp] ||= {})[lg] ||= {})[k] ||= {})[sd] ||= emptyStats()), v);
    }
  }
  return out;
}

export const emptyMethodStats = methodStats;

export const hitRate = (s) => (s.won + s.lost ? s.won / (s.won + s.lost) : null);
export const roi = (s) => (s.staked ? s.profit / s.staked : null);
export { LEVELS, comboOdds, comboStatus };

// ---- Random bets ----

const pickKey = (p) => `${p.eventId}|${p.key}`;

// Picks de un día que se pueden sortear: de todos sus análisis (estadístico,
// red neuronal y los que haya), sin repetir (vale el del análisis más
// reciente), pendientes y de partidos que aún no empiezan; sin los que ya
// salieron en un sorteo guardado. methods: qué análisis dieron cada pick.
export function randomCandidates(day, now) {
  const drawn = new Set();
  const pool = new Map();
  const list = (day?.analyses || []).slice().sort((a, b) => String(a.created).localeCompare(String(b.created)));
  for (const a of list)
    for (const p of a.picks || []) {
      const key = pickKey(p);
      if (a.method === RANDOM) drawn.add(key);
      else if (DERIVED.has(a.method)) continue;
      else if (p.status === 'pending' && p.start > now) pool.set(key, { ...p, date: day.date, methods: [...new Set([...(pool.get(key)?.methods || []), a.method])] });
    }
  return [...pool.values()].filter((p) => !drawn.has(pickKey(p)));
}

// Todo lo que se puede sortear: los días guardados desde ayer (partidos que
// empiezan pasada la medianoche) en adelante.
export async function randomPool(now = Date.now()) {
  const index = await loadIndex();
  const from = addDays(limaDateOf(now), -1);
  const pool = [];
  for (const date of Object.keys(index.days || {}).filter((d) => d >= from).sort()) pool.push(...randomCandidates(await store.read(dayPath(date)), now));
  return pool;
}

// Sorteo de n apuestas al azar y sin repetir: primero una por partido y, si se
// piden más que partidos, se completan con otras de los mismos partidos.
export function drawRandom(pool, n, rand = Math.random) {
  const order = pool.slice();
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  const out = new Set();
  const matches = new Set();
  for (const p of order) if (out.size < n && !matches.has(p.eventId)) (out.add(p), matches.add(p.eventId));
  for (const p of order) if (out.size < n) out.add(p);
  return [...out].sort((a, b) => a.start - b.start || String(a.match).localeCompare(String(b.match)));
}

// Guarda el sorteo en el historial (en el archivo del día de cada pick) como un
// análisis más, para seguir sus resultados igual que los otros. No guarda las
// que ya empezaron ni las que ya estaban en otro sorteo.
export async function saveRandomDraw(picks, { requested = picks.length, pool = picks.length } = {}, now = Date.now()) {
  const created = new Date(now).toISOString();
  const days = [];
  let saved = 0;
  for (const [date, list] of groupBy(picks, (p) => p.date)) {
    const day = await store.read(dayPath(date), { fresh: true });
    if (!day) continue;
    const drawn = new Set(day.analyses.filter((a) => a.method === RANDOM).flatMap((a) => a.picks.map(pickKey)));
    const fresh = list.filter((p) => p.start > now && !drawn.has(pickKey(p)));
    if (!fresh.length) continue;
    const events = {};
    for (const a of day.analyses) for (const p of fresh) if (a.events?.[p.eventId]) events[p.eventId] = a.events[p.eventId];
    day.analyses.push({
      id: `${RANDOM}-${now.toString(36)}`,
      method: RANDOM,
      created,
      run: created,
      date,
      draw: { requested, pool },
      events,
      picks: fresh.map(({ prices: _prices, factors: _factors, date: _date, ...p }) => ({ ...p, status: 'pending', score: null })),
      combos: [],
    });
    await store.write(dayPath(date), day, `Historial: random bets del ${date}`);
    days.push(day);
    saved += fresh.length;
  }
  if (days.length) await refreshIndex(days);
  return { saved, dates: days.map((d) => d.date) };
}

// ---- Actualizar resultados ----

// Estado de una apuesta con el resultado; si el partido terminó pero no hay
// datos para esa apuesta (p. ej. sin estadísticas de córners), se anula
// pasado el plazo.
export function legStatus(leg, res, now) {
  const status = settle(leg, { ...res, final: now - leg.start > CANCEL_FINAL_MS }, leg.sport);
  if (status) return { status };
  if (res?.state === 'finalizado' && now - leg.start > NO_DATA_MS) return { status: 'void', noData: true };
  return null;
}

function resolveLeg(leg, results, now) {
  if (leg.status !== 'pending') return false;
  const res = results[leg.eventId];
  if (!res) return false;
  const r = legStatus(leg, res, now);
  if (!r) return false;
  leg.status = r.status;
  if (r.noData) leg.noData = true;
  leg.score = res.score;
  return true;
}


const monthsBack = (n) => {
  const out = [];
  let d = limaToday();
  for (let i = 0; i < n; i++) {
    out.push(d.slice(0, 7));
    d = addDays(`${d.slice(0, 7)}-01`, -1);
  }
  return out;
};

export async function updateResults({ onProgress = () => {} } = {}) {
  const now = Date.now();
  const today = limaToday();
  const index = await loadIndex({ fresh: true });
  let skipped = 0; // partidos de Sofascore sin la extensión
  const due = (x) => x.status === 'pending' && x.start < now - GRACE_MS;

  onProgress('Buscando apuestas pendientes', 0.05);
  const dayFiles = [];
  const ids = new Set();
  const urls = {}; // para leer la página del partido si el API de Sofascore no responde
  const note = (x) => x.url && (urls[x.eventId] = x.url);
  const noClosing = (d) => index.days[d].methods?.[PRICE_TEST]?.price?.noClose > 0;
  for (const date of Object.keys(index.days).filter((d) => d <= today && (index.days[d].pendingAll > 0 || noClosing(d)))) {
    const day = await store.read(dayPath(date), { fresh: true });
    if (!day) continue;
    dayFiles.push(day);
    for (const a of day.analyses) {
      for (const leg of [...a.picks, ...(a.combos || []).flatMap((k) => k.legs)]) {
        if (!due(leg)) continue;
        ids.add(leg.eventId);
        note(leg);
      }
    }
  }
  // Apuestas demo abiertas (pestaña Apuestas): se liquidan con los mismos resultados.
  const wallet = await bets.loadWallet().catch(() => null);
  const demoLegs = bets.pendingLegs(wallet);
  for (const leg of demoLegs) if (due(leg)) (ids.add(leg.eventId), note(leg));
  const legs = [...dayFiles.flatMap((day) => day.analyses.flatMap((a) => [...a.picks, ...(a.combos || []).flatMap((k) => k.legs)])), ...demoLegs];
  const rowFiles = [];
  for (const month of monthsBack(2)) {
    const file = await readRows(month, { fresh: true });
    if (!file) continue;
    rowFiles.push({ month, file });
    for (const r of file.rows) {
      if (r.y != null || r.start >= now - GRACE_MS) continue;
      ids.add(r.eventId);
      note(r);
    }
  }

  const results = {};
  const fsRecords = {}; // registros de Flashscore de partidos de Sofascore
  const list = [...ids];
  // Partidos con apuestas que necesitan estadísticas o incidencias, y su deporte.
  const detailIds = new Set();
  const sports = new Map();
  for (const leg of legs) {
    sports.set(leg.eventId, leg.sport);
    if (due(leg) && needsRecord(leg.market)) detailIds.add(leg.eventId);
  }
  for (const { file } of rowFiles) for (const r of file.rows) if (r.y == null && needsRecord(r.market)) (detailIds.add(r.eventId), sports.set(r.eventId, r.sport));
  // Partidos automáticos (Flashscore): resultados publicados cada 8 horas.
  const auto = list.filter(provider.isAuto);
  const starts = new Map();
  for (const leg of legs) starts.set(leg.eventId, leg.start);
  for (const { file } of rowFiles) for (const r of file.rows) starts.set(r.eventId, r.start);
  const dates = new Set(auto.filter((id) => Number.isFinite(starts.get(id))).flatMap((id) => [limaDateOf(starts.get(id)), limaDateOf(starts.get(id) + 86400000)]));
  if (auto.length) onProgress('Resultados publicados', 0.1);
  // Los partidos de Sofascore también pueden tener el registro de Flashscore
  // (GitHub Actions los cruza por nombre).
  const sofa = list.filter((id) => !provider.isAuto(id));
  for (const id of sofa) if (Number.isFinite(starts.get(id))) [0, 1].forEach((d) => dates.add(limaDateOf(starts.get(id) + d * 86400000)));
  for (const date of dates) {
    const published = await provider.loadResults(date, { force: true });
    for (const id of list) {
      const p = published[id];
      if (!p) continue;
      if (provider.isAuto(id)) {
        if (results[id]?.state !== 'finalizado') results[id] = p;
      } else if (p.record) fsRecords[id] ||= { ...p.record, state: p.state };
    }
  }
  // Partidos de Sofascore: con la extensión (y sus estadísticas e incidencias
  // si alguna apuesta las necesita).
  if (sofa.length && !ext.available()) skipped = sofa.filter((id) => !fsRecords[id]).length;
  for (let i = 0; ext.available() && i < sofa.length; i += 10) {
    onProgress(`Sofascore: resultados ${Math.min(i + 10, sofa.length)} de ${sofa.length}`, 0.1 + (0.6 * i) / Math.max(1, sofa.length));
    const chunk = sofa.slice(i, i + 10);
    const detail = chunk.filter((id) => detailIds.has(id));
    const r = await ext.call('sofascore', 'getEventResults', { ids: chunk, urls: Object.fromEntries(chunk.map((id) => [id, urls[id]])), detail }, { timeout: 300000 });
    for (const [id, res] of Object.entries(r.items || {})) {
      const { raw, ...rest } = res;
      results[id] = rest;
      if (raw) results[id].record = recordFromSofascore({ sport: sports.get(id), ...raw });
    }
  }
  // Con la extensión: registros de Flashscore de los partidos de Sofascore que
  // los necesitan y que GitHub Actions no publicó (historial solo en el navegador).
  if (ext.available()) {
    const wanted = legs.filter((leg) => due(leg) && !provider.isAuto(leg.eventId) && detailIds.has(leg.eventId) && !fsRecords[leg.eventId]);
    if (wanted.length) {
      onProgress('Flashscore: estadísticas de los partidos', 0.72);
      for (const [id, rec] of await flashscoreRecords(wanted)) fsRecords[id] = rec;
    }
  }
  // Sofascore + Flashscore: se juntan los dos registros del partido.
  for (const id of sofa) {
    if (!fsRecords[id]) continue;
    const res = results[id] || { state: fsRecords[id].state, score: null };
    const fsRec = { ...fsRecords[id], state: res.state === 'finalizado' ? 'finalizado' : fsRecords[id].state };
    results[id] = { ...res, state: res.state || fsRec.state, record: mergeRecords(res.record || null, fsRec) };
    if (!results[id].record.final && res.score) results[id].record.final = [res.score.home, res.score.away];
  }

  // Props de jugador (NBA): fichas de ESPN publicadas cada 8 horas.
  const isPlayer = (x) => String(x.market).startsWith('PL.');
  const plLegs = legs.filter((l) => due(l) && isPlayer(l));
  const plRows = rowFiles.flatMap(({ file }) => file.rows.filter((r) => r.y == null && r.start < now - GRACE_MS && isPlayer(r)));
  if (plLegs.length || plRows.length) {
    onProgress('ESPN: fichas de los jugadores', 0.74);
    const boxes = await provider.loadPlayerResults({ force: true });
    // Nombre del partido de cada fila de entrenamiento (las filas no lo guardan).
    const matchOf = new Map(plLegs.map((l) => [l.eventId, l.match]));
    for (const date of new Set(plRows.filter((r) => !matchOf.has(r.eventId)).map((r) => r.date))) {
      const day = dayFiles.find((d) => d.date === date) || (await store.read(dayPath(date)).catch(() => null));
      for (const a of day?.analyses || []) for (const [id, e] of Object.entries(a.events || {})) if (!matchOf.has(id) && e?.home) matchOf.set(id, `${e.home} vs ${e.away}`);
    }
    for (const x of [...plLegs, ...plRows]) {
      if (results[x.eventId]?.players) continue;
      const g = boxesFor({ match: x.match || matchOf.get(x.eventId), start: x.start }, boxes);
      if (!g) continue;
      const prev = results[x.eventId];
      results[x.eventId] = {
        ...(prev || { score: g.score ? { home: g.score[0], away: g.score[1] } : null }),
        state: prev?.state === 'finalizado' ? prev.state : g.state,
        players: g.p,
      };
    }
  }

  onProgress('Liquidando apuestas', 0.75);
  let resolved = 0;
  const changedDays = [];
  for (const day of dayFiles) {
    let changed = false;
    // Prueba de precios: cuota de cierre de los partidos que ya terminaron.
    const tests = day.analyses.filter((a) => a.method === PRICE_TEST).flatMap((a) => a.picks);
    if (tests.some((p) => lacksClosing(p, now))) {
      onProgress('Prueba de precios: cuotas de cierre', 0.76);
      if (await readClosings(tests, { now })) changed = true;
    }
    for (const a of day.analyses) {
      for (const p of a.picks) if (resolveLeg(p, results, now)) (resolved++, (changed = true));
      for (const k of a.combos || []) {
        for (const l of k.legs) if (resolveLeg(l, results, now)) changed = true;
        const st = comboStatus(k);
        if (st !== k.status) {
          k.status = st;
          k.odds = st === 'pending' ? k.odds : comboOdds(k);
          changed = true;
        }
      }
    }
    if (changed) {
      await store.write(dayPath(day.date), day, `Historial: resultados del ${day.date}`);
      changedDays.push(day);
    }
  }
  // Apuestas demo: se liquidan las selecciones y, con ellas, cada apuesta.
  let demo = 0;
  let demoChanged = false;
  for (const leg of demoLegs) if (resolveLeg(leg, results, now)) demoChanged = true;
  if (demoChanged) {
    demo = bets.settleWallet(wallet);
    await bets.saveSettled(wallet);
  }
  let newRows = 0;
  for (const { month, file } of rowFiles) {
    let changed = false;
    for (const r of file.rows) {
      if (r.y != null) continue;
      const res = results[r.eventId];
      if (!res) continue;
      const st = legStatus(r, res, now);
      if (!st) continue;
      const status = st.status;
      // Media ganada/perdida: 0.75 / 0.25 (la red aprende la probabilidad de ganar).
      r.y = { won: 1, lost: 0, half_won: 0.75, half_lost: 0.25 }[status] ?? -1;
      changed = true;
      newRows++;
    }
    if (changed) await store.write(rowsPath(month), file, `Entrenamiento: resultados de ${month}`);
  }
  // Días cuyo resumen no coincide con su archivo (p. ej. pisado por una copia
  // vieja): se vuelve a calcular aunque no haya resultados nuevos.
  const stale = dayFiles.filter((d) => !changedDays.includes(d) && JSON.stringify(daySummary(d)) !== JSON.stringify(index.days[d.date]));
  if (changedDays.length || stale.length) await refreshIndex([...changedDays, ...stale]);

  let network = null;
  if (newRows) {
    onProgress('Reentrenando la red neuronal', 0.85);
    network = await trainNetwork();
  }
  onProgress('Listo', 1);
  return { checked: list.length, resolved, demo, newRows, skipped, network: network?.meta || null };
}

// ---- Red neuronal ----

export async function loadNetwork() {
  const saved = await store.read(MODEL).catch(() => null);
  // Una red guardada con otras variables no se usa (se reentrena con las filas actualizadas).
  return saved && saved.featureVersion === FEATURE_VERSION && saved.inputs === FEATURES.length ? Corrector.fromJSON(saved) : new Corrector({ inputs: FEATURES.length });
}

export async function trainNetwork() {
  const rows = [];
  for (const month of monthsBack(6)) {
    const file = await readRows(month, { fresh: true });
    for (const r of file?.rows || []) {
      if (!isResult(r.y)) continue;
      // Solo filas con la fórmula actual: las anteriores tienen otra escala de
      // probabilidad (y en hockey, "ambos marcan" mal leído como prórroga).
      if ((r.bv || 1) < BLEND_VERSION) continue;
      const x = upgradeFeatures(r.x, r.fv);
      if (x) rows.push({ ...r, x });
    }
  }
  const net = new Corrector({ inputs: FEATURES.length });
  if (rows.length < MIN_NEW_ROWS) {
    net.trained = false;
    net.scale = 0;
    net.meta = { trainedAt: new Date().toISOString(), samples: rows.length, reason: `Faltan resultados con la fórmula nueva del análisis estadístico: ${rows.length} de ${MIN_NEW_ROWS}` };
  } else net.train(rows.map((r) => ({ x: r.x, pBase: r.pBase, y: r.y, start: r.start, eventId: r.eventId })));
  await store.write(MODEL, net.toJSON(), `Red neuronal: reentrenada con ${net.meta.samples} resultados`);
  return net;
}

// ---- Subir lo guardado en el navegador a GitHub ----

export async function uploadLocalToGithub({ onProgress = () => {} } = {}) {
  if (!store.isGithub()) throw new Error('Configura primero el token de GitHub (⚙ Ajustes)');
  const paths = (await store.localPaths()).filter((p) => p.startsWith('data/historial/2') || p.startsWith('data/entrenamiento/'));
  const days = [];
  for (const [i, path] of paths.entries()) {
    onProgress(`Subiendo ${path}`, i / Math.max(1, paths.length));
    const local = await store.readLocal(path);
    const remote = await store.read(path, { fresh: true });
    if (path.startsWith('data/historial/')) {
      const merged = remote || { date: local.date, analyses: [] };
      const ids = new Set(merged.analyses.map((a) => a.id));
      merged.analyses.push(...local.analyses.filter((a) => !ids.has(a.id)));
      await store.write(path, merged, `Historial: subir datos locales del ${local.date}`);
      days.push(merged);
    } else {
      if (remote && !Array.isArray(remote.rows)) throw new Error(`No se pudo leer bien ${path} en GitHub; no se subió para no perder datos`);
      const merged = { rows: mergeRows(remote?.rows || [], local.rows || []) };
      await store.write(path, merged, 'Entrenamiento: subir datos locales');
    }
  }
  if (days.length) await refreshIndex(days);
  return { files: paths.length };
}

export { METHOD_NAME };
