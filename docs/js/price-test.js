// Prueba de precios: lee el comparador de cuotas de Flashscore Perú para los
// partidos analizados y arma las apuestas de prueba (sin dinero). Solo
// partidos de Flashscore (fuente Automático). El comparador responde a
// cualquier página, así que también funciona en el celular sin la extensión.
import { bestBets, closingOf, parseComparator, PRICE_GROUPS, PRICE_RULES, PRICE_SPORTS, PRICE_TEST, valueBets } from './analysis/fairprice.js';
import { selectionLabel } from './analysis/markets.js';
import { sportOf } from './sports.js';

const API = 'https://global.ds.lsapp.eu/odds/pq_graphql';
const PARALLEL = 8;
const TIMEOUT_MS = 15000;
const round = (x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

async function fetchComparator(eventId) {
  const id = String(eventId).replace(/^fs:/, '');
  const resp = await fetch(`${API}?_hash=oce&eventId=${encodeURIComponent(id)}&projectId=203&geoIpCode=PE&geoIpSubdivisionCode=PELIM`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function pool(items, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}

export const canTest = (ev) => String(ev.id).startsWith('fs:') && PRICE_SPORTS.has(ev.sport);
const pidsOf = (ev) => ({ home: ev.home?.pid ?? null, away: ev.away?.pid ?? null });

// events: partidos analizados. result: uno de los análisis recién hechos (da la
// fecha, la hora y las cuotas de Betano leídas por la extensión).
// { created, date, run, events, picks, matches, compared, failed, seen, checked, held } o null.
export async function buildPriceTest(events, result, { onProgress = () => {}, now = Date.now(), fetcher = fetchComparator } = {}) {
  const list = events.filter((e) => canTest(e) && e.state === 'pendiente' && e.start > now);
  if (!list.length || !result) return null;
  const test = { created: result.created, date: result.date, run: result.run, events: {}, picks: [], matches: list.length, compared: 0, failed: 0, seen: 0, checked: 0, held: 0 };
  let done = 0;
  await pool(list, async (ev) => {
    try {
      const groups = parseComparator(await fetcher(ev.id), ev.sport, pidsOf(ev));
      const live = result.betano?.[ev.id] ? new Map(Object.entries(result.betano[ev.id])) : null;
      const r = valueBets(groups, live);
      if (groups.size) test.compared++;
      for (const k of ['seen', 'checked', 'held']) test[k] += r[k];
      for (const b of bestBets(r.bets)) test.picks.push(pickOf(ev, b));
    } catch {
      test.failed++;
    }
    onProgress(++done, list.length);
  });
  test.picks.sort((a, b) => a.start - b.start || a.match.localeCompare(b.match));
  for (const p of test.picks) test.events[p.eventId] ||= result.events?.[p.eventId] || { id: p.eventId, sport: p.sport, start: p.start, home: p.match.split(' vs ')[0], away: p.match.split(' vs ')[1], league: '', country: '' };
  return test;
}

function pickOf(ev, b) {
  return {
    key: b.key,
    eventId: ev.id,
    sport: ev.sport,
    start: ev.start,
    match: `${ev.home.name} vs ${ev.away.name}`,
    url: ev.url || null,
    // Ids del comparador: para leer después la cuota de cierre.
    ...(ev.home?.pid && ev.away?.pid ? { pids: [ev.home.pid, ev.away.pid] } : {}),
    market: b.market,
    sel: b.sel,
    line: b.line,
    label: selectionLabel(b, ev, sportOf(ev.sport).unit),
    level: b.group, // 'principal' o 'aparte'
    p: round(b.p),
    odds: b.odds,
    listed: b.listed, // la que mostraba el comparador
    live: b.live, // true: comprobada en Betano con la extensión
    houses: b.houses,
    source: 'betano',
    status: 'pending',
    score: null,
  };
}

// La prueba como un análisis más del día.
export function priceAnalysis(test) {
  if (!test?.compared) return null;
  const { seen, checked, held, matches, compared } = test;
  return {
    id: `precio-${test.created.replace(/\D/g, '').slice(0, 14)}`,
    method: PRICE_TEST,
    created: test.created,
    run: test.run,
    date: test.date,
    rules: { ...PRICE_RULES, groups: PRICE_GROUPS.map((g) => [g.id, g.min, g.max]) },
    check: { matches, compared, seen, checked, held },
    events: test.events,
    picks: test.picks,
    combos: [],
  };
}

// Un solo pick por partido y grupo en todo el día: si otra corrida ya dio uno,
// vale el primero (es el que se habría apostado).
export function withoutRepeats(analysis, day) {
  const had = new Set((day.analyses || []).filter((a) => a.method === PRICE_TEST && a.id !== analysis.id).flatMap((a) => a.picks.map((p) => `${p.eventId}|${p.level}`)));
  return had.size ? { ...analysis, picks: analysis.picks.filter((p) => !had.has(`${p.eventId}|${p.level}`)) } : analysis;
}

// ¿Falta la cuota de cierre? Se lee cuando el partido ya terminó (el
// comparador se queda con la última antes del inicio). undefined: aún no se
// leyó; null: el comparador ya no la tiene.
const FINISHED_MS = 2.5 * 3600000;
export const lacksClosing = (p, now) => p.close === undefined && p.start < now - FINISHED_MS;

export async function readClosings(picks, { now = Date.now(), fetcher = fetchComparator } = {}) {
  const byEvent = new Map();
  for (const p of picks) if (lacksClosing(p, now)) (byEvent.get(p.eventId) || byEvent.set(p.eventId, []).get(p.eventId)).push(p);
  let read = 0;
  await pool([...byEvent], async ([id, list]) => {
    try {
      const raw = await fetcher(id);
      const [home, away] = list[0].pids || [];
      const groups = parseComparator(raw, list[0].sport, { home, away });
      for (const p of list) {
        p.close = closingOf(groups, p);
        read++;
      }
    } catch {
      // sin respuesta: se reintenta en la próxima actualización
    }
  });
  return read;
}
