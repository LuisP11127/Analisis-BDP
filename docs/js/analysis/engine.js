// Análisis de los partidos seleccionados:
//  1) Estadísticas: de Sofascore (forma, últimos partidos, H2H, bajas, votos y
//     cuotas de referencia, vía la extensión) o de los datos automáticos que
//     publica GitHub Actions (partidos "fs:" de Flashscore: últimos partidos y H2H).
//  2) Cuotas de Apuesta Total y Betano (emparejando cada partido). Sin la
//     extensión se usan las cuotas de Apuesta Total publicadas cada 8 horas.
//  3) xG de Understat (fútbol, 5 grandes ligas).
//  4) Probabilidad del modelo + probabilidad del mercado -> probabilidad base.
//  5) Red neuronal (opcional): corrige la probabilidad base.
//  6) Picks por nivel de confianza y combinadas.
import * as ext from '../ext.js';
import * as provider from '../provider.js';
import { addTeamStats } from '../flashscore-link.js';
import { sportOf } from '../sports.js';
import { clamp, groupBy, limaDateOf, logit, sigmoid } from '../util.js';
import { buildFeatures, FEATURE_VERSION } from './features.js';
import {
  candidateKey,
  looseProbabilities,
  marketProbabilities,
  PRICE_GAP,
  offersFromApuestaTotal,
  offersFromBetano,
  offersFromSofascore,
  pricesByKey,
  selectionLabel,
} from './markets.js';
import { calibrateExpected, fitStatMeans } from './calibrate.js';
import { familyOf, parseMarketId, STAT_NAME } from './catalog.js';
import { bestByName, matchEvent } from './matching.js';
import { allowedMarkets, predict } from './models.js';
import { buildCombos, DEFAULT_SETTINGS, selectPicks } from './picks.js';
import { estimate, fitTennisGames, simParams, statPriors } from './simulate.js';
import { xgFromTeamStats } from './teamstats.js';
import { newsFeatures, prepareNews } from './news.js';
import { playerProbability, playersFor } from './players.js';
import { labelOf } from './catalog.js';

// Ligas de Understat según el id de torneo de Sofascore.
const UNDERSTAT_LEAGUES = { 17: 'EPL', 8: 'La_liga', 35: 'Bundesliga', 23: 'Serie_A', 34: 'Ligue_1' };
const DETAILS_PER_CALL = 5;
const BETTABLE = ['apuestatotal', 'betano'];

// Probabilidad base: mezcla (en escala logit) del modelo y del mercado. La
// diferencia del modelo respecto del mercado se acota con una curva monótona
// que satura en ±tau (cuanto más discrepa el modelo, más empuja, pero nunca
// más que tau): protege de cruces de copa entre divisiones o plantillas
// alternativas, donde el modelo crudo no ve la diferencia y el mercado sí.
// kind 'player': props de jugador, con datos propios del jugador (más peso al modelo).
// loose: la probabilidad del mercado es aproximada (grupo incompleto).
const TAU = { points: 0.5, tennis: 0.6, generic: 0.6, player: 1.0 };
const W_MARKET = { points: 0.8, tennis: 0.76, generic: 0.76, player: 0.6 };
export function blend(pModel, pMarket, quality, kind, { loose = false } = {}) {
  if (pModel == null && pMarket == null) return null;
  if (pMarket == null) return sigmoid(0.75 * logit(pModel)); // sin mercado: moderar el modelo
  if (pModel == null) return pMarket;
  const lMkt = logit(pMarket);
  const delta = logit(pModel) - lMkt;
  const tau = TAU[kind] ?? 0.75;
  const deltaEff = delta / Math.sqrt(1 + (delta / tau) ** 2);
  let wMarket = W_MARKET[kind] ?? (quality >= 0.6 ? 0.62 : 0.78);
  if (loose) wMarket = Math.min(wMarket, 0.55);
  return sigmoid(lMkt + (1 - wMarket) * deltaEff);
}

// Cuotas de las casas sin las que no cuadran con la más baja (más de 10
// puntos de probabilidad: 1.70 frente a 1.08 suele ser otro mercado mal leído).
// Así las combinadas de cada casa tampoco usan esas cuotas.
export function consistentPrices(prices) {
  const bettable = BETTABLE.filter((s) => prices[s] > 1);
  if (bettable.length < 2) return prices;
  const low = Math.min(...bettable.map((s) => prices[s]));
  const out = { ...prices };
  for (const s of bettable) if (1 / low - 1 / prices[s] > PRICE_GAP) delete out[s];
  return out;
}

// Mejor cuota entre las casas. Si una paga mucho más que la otra por la misma
// apuesta (más de 10 puntos de probabilidad: 1.70 frente a 1.08), casi siempre
// es un mercado mal leído (otro periodo, otra línea): se usa la más baja.
export function bestPrice(prices) {
  const list = BETTABLE.filter((s) => prices[s] > 1).map((source) => ({ source, price: prices[source] }));
  if (list.length) {
    const low = Math.min(...list.map((x) => x.price));
    const ok = list.filter((x) => 1 / low - 1 / x.price <= PRICE_GAP);
    return ok.reduce((a, b) => (b.price > a.price ? b : a));
  }
  if (prices.sofascore > 1) return { source: 'sofascore', price: prices.sofascore, reference: true };
  return null;
}

// Mercados en que las casas no se parecen (más de 12 puntos de probabilidad sin
// margen): uno de los dos está mal leído y no se apuesta. Set de claves.
export function conflictingKeys(offers) {
  const per = BETTABLE.map((s) => marketProbabilities(offers.filter((o) => o.source === s)));
  const out = new Set();
  for (const [key, p] of per[0]) {
    const q = per[1].get(key);
    if (q != null && Math.abs(p - q) > 0.12) out.add(key);
  }
  return out;
}

// El modelo lo da casi seguro (95 % o más) y la cuota paga como si fuera
// dudoso (80 % o menos): señal de mercado mal leído (p. ej. "más de 0.5 goles"
// que en realidad era de un periodo). No se apuesta.
const implausible = (pModel, price) => pModel != null && price > 1 && ((pModel >= 0.95 && 1 / price <= 0.8) || (pModel <= 0.05 && 1 / price >= 0.2));

function formText(f) {
  if (!f?.last5?.length) return '';
  return f.last5.map((r) => ({ W: 'G', D: 'E', L: 'P' })[r]).join('');
}

// Datos que explican el pick (se muestran en la tarjeta).
function factorsFor(ev, d, model, c) {
  const out = [];
  const fh = model?.form?.home;
  const fa = model?.form?.away;
  if (fh && fa) out.push(`Forma: ${ev.home.name} ${formText(fh)} · ${ev.away.name} ${formText(fa)}`);
  const e = model?.expected;
  if (e && model.kind === 'goals') out.push(`Esperado: ${e.home.toFixed(2)} – ${e.away.toFixed(2)}${e.xg ? ' (con xG)' : ''}`);
  if (e && model.kind === 'points') out.push(`Esperado: ${e.home.toFixed(0)} – ${e.away.toFixed(0)} (total ${e.total.toFixed(1)})`);
  if (d?.h2h && d.h2h.homeWins + d.h2h.draws + d.h2h.awayWins > 0) out.push(`H2H: ${d.h2h.homeWins}-${d.h2h.draws}-${d.h2h.awayWins}`);
  if (ev.home.ranking && ev.away.ranking) out.push(`Ranking: ${ev.home.ranking} vs ${ev.away.ranking}`);
  const miss = d?.missing;
  if (miss && (miss.home.length || miss.away.length)) out.push(`Bajas: ${miss.home.length} local · ${miss.away.length} visita`);
  // Mercados simulados: promedios de cada equipo en la estadística del mercado.
  const spec = parseMarketId(c.market);
  const ts = d?.teamStats;
  const st = spec && spec.stat !== 'score' ? spec.stat : null;
  if (st && ts?.home?.[st] && ts?.away?.[st]) {
    const f = (x) => (Math.round(x * 10) / 10).toString();
    out.push(`${STAT_NAME[st] || st} por partido: ${ev.home.name} ${f(ts.home[st].for)} (recibe ${f(ts.home[st].against)}) · ${ev.away.name} ${f(ts.away[st].for)} (recibe ${f(ts.away[st].against)})`);
  }
  if (c.pMarket != null) out.push(`Mercado: ${Math.round(c.pMarket * 100)}%`);
  if (c.pModel != null) out.push(`${c.via === 'simulación' ? `Simulación (${SIMULATIONS} partidos)` : 'Modelo'}: ${Math.round(c.pModel * 100)}%`);
  return out;
}

async function sofascoreDetails(events, sources, progress) {
  const details = {};
  let failed = 0;
  for (let i = 0; i < events.length; i += DETAILS_PER_CALL) {
    progress(`Sofascore: estadísticas ${Math.min(i + DETAILS_PER_CALL, events.length)} de ${events.length}`, (0.6 * i) / events.length);
    const chunk = events.slice(i, i + DETAILS_PER_CALL).map((e) => ({
      id: e.id,
      sport: e.sport,
      homeId: e.home.id,
      awayId: e.away.id,
      homeSlug: e.home.slug || null,
      awaySlug: e.away.slug || null,
      start: e.start,
      url: e.url || null,
    }));
    try {
      const r = await ext.call('sofascore', 'getEventDetails', { events: chunk }, { timeout: 400000 });
      Object.assign(details, r.items);
      failed += r.failed || 0;
      sources.sofascore = { ok: true, mode: r.mode, failed };
    } catch (e) {
      sources.sofascore = { ok: false, error: e.message };
    }
  }
  return details;
}

const BETANO_PAGES = 150; // partidos de los que se piden todos los mercados a Betano (pestaña «Todo» de su página)

async function bookmakerOffers(events, sources, progress, { allMarkets = true } = {}) {
  const offers = new Map(); // id de Sofascore -> ofertas
  const add = (id, list) => offers.set(id, [...(offers.get(id) || []), ...list]);
  const bySport = groupBy(events, (e) => e.sport);
  const offerErrors = [];

  progress('Apuesta Total: cuotas', 0.65);
  let atMatched = 0;
  const atStats = {}; // mercados reconocidos / sin modelar (de jugador, de torneo...)
  for (const [sport, evs] of bySport) {
    try {
      const from = Math.min(...evs.map((e) => e.start)) - 3 * 3600000;
      const to = Math.max(...evs.map((e) => e.start)) + 3 * 3600000;
      const list = (await ext.call('apuestatotal', 'getEventList', { sport, from, to })).items;
      const pairs = new Map();
      for (const ev of evs) {
        const m = matchEvent(ev, list, { toleranceMin: sport === 'tennis' ? 90 : 25 });
        if (m) pairs.set(m.item.eventId, { ev, m });
      }
      if (!pairs.size) continue;
      const { items } = await ext.call('apuestatotal', 'getMarkets', { eventIds: [...pairs.keys()], sport }, { timeout: 120000 });
      for (const [atId, { ev, m }] of pairs) {
        try {
          const list2 = offersFromApuestaTotal(items[atId] || [], m.item, ev, m.swapped, atStats);
          if (list2.length) atMatched++;
          add(ev.id, list2);
        } catch (e) {
          offerErrors.push(`Apuesta Total, ${describeError(ev, e)}`);
        }
      }
      sources.apuestatotal = { ok: true, matched: atMatched, markets: topNames(atStats) };
    } catch (e) {
      sources.apuestatotal = { ok: false, error: e.message };
    }
  }
  sources.apuestatotal ||= { ok: true, matched: 0 };

  progress('Betano: cuotas', 0.72);
  let bMatched = 0;
  const matched = []; // { ev, m } para pedir todos los mercados de cada partido
  const bErrors = [];
  for (const [sport, evs] of bySport) {
    try {
      const list = (await ext.call('betano', 'getOdds', { sport, leagues: evs.map((e) => ({ league: e.tournament?.name || '', country: e.category?.name || '' })) }, { timeout: 240000 })).items;
      for (const ev of evs) {
        const m = matchEvent(ev, list, { toleranceMin: sport === 'tennis' ? 90 : 25 });
        if (m) matched.push({ ev, m });
      }
    } catch (e) {
      bErrors.push(`${sport}: ${e.message}`);
    }
  }
  // Basta con que responda en algún deporte.
  sources.betano = bErrors.length === bySport.size ? { ok: false, error: bErrors.join(' | ') } : { ok: true, matched: 0, ...(bErrors.length ? { partial: bErrors } : {}) };
  // Todos los mercados: la lista de cada liga trae solo los principales; se
  // pide la pestaña «Todo» de cada partido (Goles, Córners, Tarjetas... con
  // todas sus líneas).
  const full = {};
  const withUrl = allMarkets ? matched.filter((x) => x.m.item.url).slice(0, BETANO_PAGES) : [];
  for (let i = 0; i < withUrl.length; i += 4) {
    progress(`Betano: todos los mercados ${Math.min(i + 4, withUrl.length)} de ${withUrl.length}`, 0.74 + (0.06 * i) / withUrl.length);
    const chunk = withUrl.slice(i, i + 4);
    try {
      const r = await ext.call('betano', 'getEventMarkets', { urls: Object.fromEntries(chunk.map((x) => [x.ev.id, x.m.item.url])) }, { timeout: 240000 });
      Object.assign(full, r.items);
    } catch (e) {
      sources.betanoPages = { ok: false, error: e.message };
    }
  }
  const stats = {};
  for (const { ev, m } of matched) {
    try {
      const markets = full[ev.id]?.length > (m.item.markets?.length || 0) ? full[ev.id] : m.item.markets;
      const list2 = offersFromBetano(markets, m.item, ev, m.swapped, stats);
      if (list2.length) bMatched++;
      add(ev.id, list2);
    } catch (e) {
      offerErrors.push(`Betano, ${describeError(ev, e)}`);
    }
  }
  if (offerErrors.length) sources.cuotasConError = { ok: false, events: offerErrors.length, error: offerErrors.slice(0, 6).join(' · ') };
  if (sources.betano?.ok) sources.betano = { ok: true, matched: bMatched, pages: Object.keys(full).length, ...(withUrl.length < matched.filter((x) => x.m.item.url).length ? { pagesMissing: matched.filter((x) => x.m.item.url).length - withUrl.length } : {}), markets: topNames(stats) };
  return offers;
}

async function understatXg(events, sources, progress) {
  const out = new Map();
  const byLeague = groupBy(
    events.filter((e) => e.sport === 'football' && UNDERSTAT_LEAGUES[e.tournament?.id]),
    (e) => UNDERSTAT_LEAGUES[e.tournament.id],
  );
  if (!byLeague.size) return out;
  progress('Understat: goles esperados (xG)', 0.82);
  for (const [league, evs] of byLeague) {
    try {
      const { items } = await ext.call('understat', 'getTeamStrength', { league });
      for (const ev of evs) {
        const home = bestByName(ev.home.name, items);
        const away = bestByName(ev.away.name, items);
        if (home && away) out.set(ev.id, { home, away });
      }
      sources.understat = { ok: true, matched: out.size };
    } catch (e) {
      sources.understat = { ok: false, error: e.message };
    }
  }
  return out;
}

// Noticias de Flashscore, ESPN y FotMob (con la extensión, al momento; sin
// ella, las publicadas cada 8 horas). Solo las usa la red neuronal.
async function loadArticles(withExt, sources, progress) {
  progress('Noticias: Flashscore, ESPN y FotMob', 0.84);
  const articles = [];
  const used = [];
  if (withExt) {
    for (const [source, fn] of [
      ['flashscore', 'getNews'],
      ['espn', 'getAllNews'],
      ['fotmob', 'getNews'],
    ]) {
      try {
        const { items } = await ext.call(source, fn, {}, { timeout: 60000 });
        articles.push(...items);
        if (items.length) used.push(source);
      } catch {
        // fuente de noticias no disponible
      }
    }
  }
  if (!articles.length) {
    articles.push(...(await provider.loadNews()));
    if (articles.length) used.push('publicadas');
  }
  articles.splice(0, articles.length, ...prepareNews(articles));
  sources.noticias = articles.length ? { ok: true, matched: articles.length, via: used.join(', ') } : { ok: false, error: 'Sin noticias disponibles' };
  return articles;
}

const halfLines = (offers, market) => [...new Set(offers.filter((o) => o.market === market && o.line != null).map((o) => o.line))];

// Los 40 nombres de mercado sin reconocer más frecuentes (para el aviso de la fuente).
function topNames(stats) {
  if (!stats?.unknownNames) return stats;
  const top = Object.entries(stats.unknownNames).sort((a, b) => b[1] - a[1]).slice(0, 40);
  return { ...stats, unknownNames: Object.fromEntries(top) };
}

// "Local vs Visita: mensaje (archivo.js:línea)" para avisar qué partido falló y dónde.
export function describeError(ev, e) {
  const at = String(e?.stack || '')
    .split('\n')
    .map((l) => l.match(/([\w-]+\.js):(\d+)/))
    .find(Boolean);
  return `${ev.home?.name || '?'} vs ${ev.away?.name || '?'}: ${e?.message || e}${at ? ` (${at[1]}:${at[2]})` : ''}`;
}

export const SIMULATIONS = 2500;

// Formato del partido (mejor de 3/5 sets, rondas en esports...) según el torneo y las cuotas.
export function inferFormat(ev, offers = []) {
  const name = `${ev.category?.name || ''} ${ev.tournament?.name || ''}`;
  const scores = offers.filter((o) => o.market === 'CS').map((o) => String(o.sel));
  const maxScore = Math.max(0, ...scores.flatMap((x) => x.split(/[-,!]/).map(Number).filter(Number.isFinite)));
  if (ev.sport === 'tennis') {
    const women = /wta|femenin|mujeres|women|\bf\b/i.test(name);
    return { women, bestOf: !women && /grand slam|australian open|roland garros|wimbledon|us open|copa davis/i.test(name) ? 5 : 3 };
  }
  if (ev.sport === 'table-tennis') return { bestOf: maxScore >= 4 ? 7 : 5 };
  if (ev.sport === 'esports') return { rounds: /counter|cs2|cs:go|csgo|valorant/i.test(name), bestOf: maxScore >= 3 ? 5 : maxScore === 2 ? 3 : 3 };
  if (ev.sport === 'darts') {
    const sets = offers.some((o) => /@s\d/.test(o.market));
    return sets ? { sets: true, bestOf: Math.max(3, maxScore * 2 - 1) } : { sets: false, bestOfLegs: Math.max(5, maxScore * 2 - 1) };
  }
  return {};
}

// Qué tan confiable es el modelo para un mercado (0 a 1): con estadísticas de
// equipo usa cuántos partidos hay; sin ellas, casi todo lo decide el mercado.
// Los mercados del marcador simulados con lo esperado ya calibrado con las
// cuotas principales valen al menos 0.5.
function qualityFor(spec, model, d, calibrated) {
  const base = model?.quality ?? 0;
  if (!spec || spec.stat === 'score' || spec.stat === 'sets') return calibrated ? Math.max(base, 0.5) : base;
  const n = Math.min(d?.teamStats?.home?.[spec.stat]?.n ?? 0, d?.teamStats?.away?.[spec.stat]?.n ?? 0);
  // Las líneas de estadísticas de la casa suelen ser más fiables que 8 partidos por equipo.
  return n ? Math.min(1, n / 8) * 0.55 : 0.15;
}

// Candidatos (todas las selecciones con cuota y probabilidad) de un partido, sin
// aplicar todavía el método (estadístico o red neuronal).
//  1) Modelo propio (Poisson / normal / ganador) para los mercados principales.
//  2) Probabilidad base de esos mercados (modelo + mercado).
//  3) Lo esperado se calibra con esa base y se simulan los demás mercados
//     (mitades, cuartos, sets, córners, marcador exacto, combinados...).
export function baseCandidates(ev, d, offers, { xg, simulations = SIMULATIONS } = {}) {
  const cfg = sportOf(ev.sport);
  const allowed = allowedMarkets(cfg);
  const legacy = offers.filter((o) => allowed.has(o.market));
  const model = predict(ev, d, cfg, { lines: { OU: halfLines(legacy, 'OU'), HCP: halfLines(legacy, 'HCP') }, xg });
  const kind = model?.kind || cfg.model;
  const pMarket = marketProbabilities(offers);
  const conflicts = conflictingKeys(offers);
  const pLoose = looseProbabilities(offers);
  const prices = pricesByKey(offers);
  const keys = new Map();
  for (const c of model?.candidates || []) if (allowed.has(c.market)) keys.set(candidateKey(c.market, c.sel, c.line), { ...c, pModel: c.p, via: 'modelo' });
  for (const key of prices.keys()) {
    if (keys.has(key)) continue;
    const [market, sel, line] = key.split('|');
    keys.set(key, { market, sel, line: line === '' ? null : Number(line), pModel: null });
  }
  // Base de los mercados principales: con ella se calibra la simulación.
  const targets = [];
  for (const [key, c] of keys) {
    if (!allowed.has(c.market)) continue;
    const p = blend(c.pModel, pMarket.get(key) ?? null, model?.quality ?? 0, kind);
    if (p != null && (c.pModel != null || pMarket.has(key))) targets.push({ market: c.market, sel: c.sel, line: c.line, p });
  }
  const expected = calibrateExpected(ev.sport, cfg, model?.expected || null, targets);
  const calibrated = Boolean(expected?.calibrated);
  const simModel = expected ? { ...(model || { kind, quality: 0 }), expected } : model;
  const winTarget = targets.find((t) => t.market === 'ML' && t.sel === 'home');

  // Mercados de jugador: sus últimos partidos (ESPN). Sin datos del jugador no se usan.
  const playerNames = new Map(offers.filter((o) => o.player).map((o) => [o.market, o.player]));
  for (const [key, c] of keys) {
    if (!c.market.startsWith('PL.')) continue;
    const r = playerProbability(parseMarketId(c.market), c.sel, c.line, d?.players);
    if (!r) {
      keys.delete(key);
      continue;
    }
    Object.assign(c, { pModel: r.p, via: 'jugador', playerQuality: r.quality, playerFactors: r.factors, player: playerNames.get(c.market) || r.player });
  }

  // Mercados sin modelo propio (y líneas asiáticas): partidos simulados.
  const need = [...keys.entries()].filter(([, c]) => c.pModel == null);
  let simulated = 0;
  if (need.length && simulations > 0) {
    // Córners, tarjetas, tiros...: promedios de los equipos ajustados a las líneas de la casa.
    const statMeans = fitStatMeans(statPriors(ev.sport, d?.teamStats), pMarket);
    let params = simParams(ev, cfg, simModel, { teamStats: d?.teamStats, winProb: winTarget?.p ?? null, format: inferFormat(ev, offers), statMeans });
    // Tenis: el total de juegos se ajusta con la línea más pareja del mercado.
    const games = [...pMarket].filter(([k]) => k.startsWith('OU.games|over|')).sort((x, y) => Math.abs(x[1] - 0.5) - Math.abs(y[1] - 0.5))[0];
    if (params?.sport === 'tennis' && games) params = fitTennisGames(params, Number(games[0].split('|')[2]), games[1]);
    if (params) {
      const est = estimate(params, need.map(([key, c]) => ({ key, market: c.market, sel: c.sel, line: c.line })), { n: simulations, seed: hashSeed(ev.id) });
      for (const [key, c] of need) {
        const r = est.get(key);
        if (!r) continue;
        c.pModel = r.p;
        c.via = 'simulación';
        simulated++;
      }
    }
  }
  const out = [];
  for (const [key, c] of keys) {
    const spec = parseMarketId(c.market);
    const exact = pMarket.get(key) ?? null;
    const pm = exact ?? pLoose.get(key) ?? null;
    const quality = c.via === 'jugador' ? c.playerQuality : c.via === 'simulación' ? qualityFor(spec, model, d, calibrated) : model?.quality ?? 0;
    // Sin datos del equipo para esa estadística no se inventa una probabilidad.
    if (exact == null && c.via === 'simulación' && quality < 0.25) continue;
    const pBase = blend(c.pModel, pm, quality, c.via === 'jugador' ? 'player' : kind, { loose: exact == null });
    const priceMap = consistentPrices(prices.get(key) || {});
    const best = bestPrice(priceMap);
    if (pBase == null || !best) continue; // sin cuota no se puede apostar ni aprender
    // Mercado probablemente mal leído: las casas no cuadran, el modelo lo da casi
    // seguro y la cuota no, o la ventaja sería de más del 50 % (p. ej. 89 % a cuota 27).
    if (conflicts.has(key) || implausible(c.pModel, best.price) || (!best.reference && pBase * best.price > 1.5)) continue;
    const cand = {
      key,
      eventId: ev.id,
      sport: ev.sport,
      start: ev.start,
      market: c.market,
      sel: c.sel,
      line: c.line,
      family: familyOf(spec),
      pModel: c.pModel,
      pMarket: exact,
      // Aproximada (grupo incompleto de la casa): para los filtros de picks cuando no hay exacta.
      ...(exact == null && pm != null ? { pMarketLoose: Math.round(pm * 10000) / 10000 } : {}),
      pBase,
      quality,
      via: c.via || 'mercado',
      prices: priceMap,
      best,
    };
    cand.x = buildFeatures({ ...cand, price: best.price }, { sport: ev.sport, cfg, model, details: d, spec, quality });
    if (c.via === 'jugador') {
      cand.label = labelOf(c.market, c.sel, c.line, ev.sport, { player: c.player });
      cand.factors = [...c.playerFactors, ...(cand.pMarket != null ? [`Mercado: ${Math.round(cand.pMarket * 100)}%`] : []), `Modelo del jugador: ${Math.round(c.pModel * 100)}%`];
    } else {
      cand.label = selectionLabel(cand, ev, cfg.unit);
      cand.factors = factorsFor(ev, d, model, cand);
    }
    out.push(cand);
  }
  return { model, expected, candidates: out, simulated };
}

// Aplica el método: con red neuronal corrige la probabilidad base.
export function applyMethod(candidates, method, network) {
  return candidates.map((c) => {
    let p = method === 'red_neuronal' && network ? network.predict(c.x, c.pBase) : c.pBase;
    p = clamp(p, 0.001, 0.999);
    return { ...c, p, ev: p * c.best.price - 1 };
  });
}

// Candidatos de un partido con el método ya aplicado.
export function analyzeEvent(ev, d, offers, { xg, network = null, method = 'estadistico', simulations } = {}) {
  const { model, candidates } = baseCandidates(ev, d, offers, { xg, simulations });
  return { model, candidates: applyMethod(candidates, method, network) };
}

// Semilla fija por partido: el mismo partido da las mismas probabilidades.
function hashSeed(id) {
  let h = 2166136261;
  for (const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return h >>> 0;
}

const summaryOf = (ev) => ({
  id: ev.id,
  sport: ev.sport,
  start: ev.start,
  league: ev.tournament?.name || '',
  country: ev.category?.name || '',
  home: ev.home.name,
  away: ev.away.name,
  url: ev.url || null,
});

// Estadísticas, cuotas y xG publicados para los partidos automáticos.
async function publishedData(events, details, sources, progress) {
  progress('Datos automáticos: estadísticas y cuotas', 0.1);
  const out = await provider.detailsFor(events);
  let withStats = 0;
  for (const ev of events) {
    const d = out.get(ev.id)?.details;
    if (!d) continue;
    details[ev.id] = d;
    if (d.lastHome.length || d.lastAway.length) withStats++;
  }
  const generated = [...out.values()].map((x) => x?.generated).filter(Boolean).sort()[0] || null;
  sources.flashscore = { ok: true, matched: withStats, generated };
  return out;
}

// Espera a que la página se dibuje; con la pestaña oculta (sin cuadros) o en
// Node sigue a los 50 ms.
function nextFrame() {
  return new Promise((resolve) => {
    let done = false;
    const go = () => !done && ((done = true), setTimeout(resolve, 0));
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(go);
    setTimeout(go, 50);
  });
}

export function analysisDate(events) {
  if (!events.length) return null;
  const count = new Map();
  for (const e of events) count.set(limaDateOf(e.start), (count.get(limaDateOf(e.start)) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
}

export const METHODS = ['estadistico', 'red_neuronal'];

// events: partidos seleccionados (de Sofascore o automáticos). Junta los datos
// una sola vez y devuelve un análisis por cada método pedido:
// { estadistico: análisis, red_neuronal: análisis }.
export async function analyzeMany(events, { methods = ['estadistico'], settings = DEFAULT_SETTINGS, network = null, onProgress = () => {} } = {}) {
  const sources = {};
  const pending = events.filter((e) => e.state === 'pendiente');
  const auto = pending.filter((e) => provider.isAuto(e.id));
  const sofa = pending.filter((e) => !provider.isAuto(e.id));
  const withExt = ext.available();
  if (sofa.length && !withExt) throw new Error('Los partidos de Sofascore necesitan la extensión. Elige la fuente "Automático" o abre la página en la PC con la extensión.');

  const details = sofa.length ? await sofascoreDetails(sofa, sources, onProgress) : {};
  // Sofascore + Flashscore: estadísticas de los equipos de ambas fuentes.
  if (sofa.length) await addTeamStats(sofa, details, sources, onProgress);
  const published = auto.length ? await publishedData(auto, details, sources, onProgress) : new Map();
  const offers = withExt ? await bookmakerOffers(pending, sources, onProgress, { allMarkets: settings.betanoAllMarkets !== false }) : new Map();
  const xg = sofa.length && withExt ? await understatXg(sofa, sources, onProgress) : new Map();

  // Partidos automáticos: cuotas publicadas de Apuesta Total si no se
  // obtuvieron en vivo con la extensión.
  let usedPublished = 0;
  for (const ev of auto) {
    const p = published.get(ev.id);
    if (!p) continue;
    const live = offers.get(ev.id) || [];
    if (p.offers.length && !live.some((o) => o.source === 'apuestatotal')) {
      offers.set(ev.id, [...live, ...p.offers]);
      usedPublished++;
    } else if (!live.some((o) => o.source === 'apuestatotal' && o.market.startsWith('PL.'))) {
      // Una extensión anterior a la 0.5 no pide los mercados de jugador: se usan los publicados.
      const props = p.offers.filter((o) => o.market.startsWith('PL.'));
      if (props.length) offers.set(ev.id, [...live, ...props]);
    }
    if (p.xg) xg.set(ev.id, p.xg);
  }
  if (usedPublished) {
    const at = sources.apuestatotal;
    sources.apuestatotal = { ok: true, matched: (at?.ok ? at.matched : 0) + usedPublished, published: true };
  }
  if (auto.some((e) => xg.has(e.id))) sources.understat ||= { ok: true, matched: auto.filter((e) => xg.has(e.id)).length };

  // Props de jugador de la NBA: últimos partidos de cada jugador (ESPN, publicados cada 8 horas).
  const basket = pending.filter((e) => e.sport === 'basketball' && (offers.get(e.id) || published.get(e.id)?.offers || []).some((o) => o.market.startsWith('PL.')));
  if (basket.length) {
    onProgress('ESPN: últimos partidos de los jugadores', 0.83);
    const data = await provider.loadPlayers().catch(() => null);
    let withPlayers = 0;
    for (const ev of basket) {
      const players = playersFor(ev, data);
      if (!players) continue;
      details[ev.id] = { ...(details[ev.id] || {}), players };
      withPlayers++;
    }
    sources.jugadores = data ? { ok: true, matched: withPlayers, generated: data.generated } : { ok: false, error: 'Sin datos de jugadores publicados' };
  }

  // Noticias de cada equipo (para las variables de la red neuronal).
  const articles = pending.length ? await loadArticles(withExt, sources, onProgress) : [];
  let withNews = 0;
  for (const ev of pending) {
    const news = newsFeatures(ev, articles);
    if (!news) continue;
    details[ev.id] = { ...(details[ev.id] || {}), news };
    if (news.home.n || news.away.n) withNews++;
  }
  if (sources.noticias) sources.noticias.events = withNews;

  const created = new Date().toISOString();
  // Día del análisis: el de la mayoría de los partidos (si se cuela uno de la
  // noche anterior, el análisis no se guarda en el día de ese partido).
  const date = analysisDate(pending);
  // Probabilidades de cada partido (una sola vez para todos los métodos).
  const base = [];
  const betano = {}; // cuotas de Betano leídas ahora (para la prueba de precios): partido -> { clave: cuota }
  const eventInfo = {};
  const failed = [];
  let simulated = 0;
  for (const [i, ev] of pending.entries()) {
    onProgress(`Calculando probabilidades ${i + 1} de ${pending.length}`, 0.86 + (0.12 * i) / Math.max(1, pending.length));
    await nextFrame(); // deja que la página muestre el avance antes del cálculo
    let all = [];
    let r;
    // Un partido con datos raros no debe tumbar todo el análisis: se salta y se informa.
    try {
      const sofaOffers = offersFromSofascore(details[ev.id]?.odds, ev);
      all = [...sofaOffers, ...(offers.get(ev.id) || [])];
      const own = pricesByKey(all.filter((o) => o.source === 'betano'));
      if (own.size) betano[ev.id] = Object.fromEntries([...own].filter(([, x]) => x.betano).map(([key, x]) => [key, x.betano]));
      // xG: Understat o, si no, el promedio de Flashscore de los últimos partidos.
      r = baseCandidates(ev, details[ev.id], all, { xg: xg.get(ev.id) || xgFromTeamStats(details[ev.id]?.teamStats) || undefined });
    } catch (e) {
      failed.push(describeError(ev, e));
      eventInfo[ev.id] = { ...summaryOf(ev), hasModel: false, quality: 0, bookmakers: [...new Set(all.map((o) => o.source))], markets: 0, error: e.message };
      continue;
    }
    simulated += r.simulated;
    base.push(...r.candidates);
    eventInfo[ev.id] = {
      ...summaryOf(ev),
      hasModel: Boolean(r.model),
      quality: r.model?.quality ?? 0,
      bookmakers: [...new Set(all.map((o) => o.source))],
      markets: new Set(all.map((o) => o.market)).size,
      teamStats: Boolean(details[ev.id]?.teamStats),
      ...(details[ev.id]?.fsId ? { fsId: details[ev.id].fsId } : {}),
    };
  }
  sources.simulacion = { ok: true, matched: simulated };
  if (failed.length) sources.errores = { ok: false, events: failed.length, error: failed.slice(0, 6).join(' · ') };
  const out = {};
  for (const method of methods) {
    const net = method === 'red_neuronal' ? network : null;
    const candidates = applyMethod(base, method, net);
    out[method] = {
      id: `${method === 'red_neuronal' ? 'rn' : 'est'}-${created.replace(/\D/g, '').slice(0, 14)}`,
      method,
      created,
      run: created, // los análisis hechos juntos comparten "run"
      date,
      settings: { ...settings },
      network: net ? { trained: net.trained, samples: net.meta?.samples || 0 } : null,
      sources,
      events: eventInfo,
      betano,
      candidates,
      picks: selectPicks(candidates, settings),
      combos: buildCombos(candidates, settings),
      skipped: events.length - pending.length,
      featureVersion: FEATURE_VERSION,
    };
  }
  onProgress('Listo', 1);
  return out;
}

// Un solo método (atajo de analyzeMany).
export async function analyze(events, { method = 'estadistico', ...opts } = {}) {
  return (await analyzeMany(events, { ...opts, methods: [method] }))[method];
}
