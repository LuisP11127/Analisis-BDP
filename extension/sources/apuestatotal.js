// Apuesta Total: cuotas. El sportsbook lo provee kmianko:
//  1) /api/pulse/snapshot/events      -> todos los eventos (todos los deportes)
//  2) /api/eventlist/eu/markets/all   -> mercados y cuotas de una lista de eventos
// No requieren cuenta y funcionan también desde los servidores de GitHub.
import { fetchData } from '../lib/net.js';

const BASE = 'https://prod20392.kmianko.com';
const PAGE = `${BASE}/es-pe/spbkv3?operatorToken=logout`;
const IDS_PER_REQUEST = 10;

// Tipos de mercado que usa el propio sportsbook. Fútbol: 1X2, doble
// oportunidad, total de goles y ambos anotan. Resto: ganador, total y hándicap.
// Tipos de mercado de Apuesta Total (descubiertos pidiendo ML/OU/HC/QA del 0
// al 999 para un partido de cada deporte). Se piden todos para cualquier
// deporte: los que no existen simplemente no vuelven.
const TYPES_BY_SPORT = {
  // Fútbol: principales y, en una 2.ª línea, los de estadísticas, mitades, rangos y combinados
  // (vistos en la página de cada partido: /api/eventpage/events/<id>).
  football:
    'ML0 ML1 ML2 ML14 ML20 ML39 ML159 ML160 ML235 ML619 OU0 OU1 OU2 OU7 OU10 OU14 OU22 OU52 OU200 OU201 OU249 OU257 OU615 OU619 OU621 HC0 HC1 HC10 HC14 HC157 HC270 HC359 HC619 QA38 QA60 QA61 QA62 QA119 QA144 QA158 QA262 QA272 QA696 ' +
    'HC2 HC271 HC2219 ML15 ML16 ML22 ML117 ML141 ML1370 ML5098 ML5099 ML5153 ML5171 ML5188 ML5313 ML6073 OU121 OU1445 OU1967 OU1968 OU1969 OU1970 OU1971 OU1972 OU1973 OU1974 OU2078 OU2079 OU2083 OU2086 OU3569 OU4301 OU4997 OU5083 OU5107 OU5542 OU6010 OU6031 OU6032 OU6033 OU6034 OU6305 OU6306 OU6309 ' +
    'QA89 QA93 QA145 QA154 QA267 QA274 QA277 QA278 QA285 QA286 QA616 QA697 QA698 QA701 QA1334 QA2934 QA2936 QA3580 QA3583 QA4030 QA4031 QA4200 QA4261 QA4274 QA4300 QA4302 QA4303 QA4405 QA4451 QA4452 QA4930 QA4931 QA4977 QA5081 QA5097 QA5100 QA5151 QA5152 QA5185 QA5193 QA5194 QA5195 QA5197 QA5200 QA5202 QA5314 QA5317 QA5318 QA5373 QA5374 QA5375 QA5505 QA5517 QA5528 QA5536 QA5538 QA5540 QA6012 QA6020 QA6024 QA6029 QA6030 QA6035 QA6038 QA6078 QA6079 QA6080 QA6093 QA6095 QA6096 QA6097 QA6098 QA6099 QA6113 QA6136 QA6137 QA6316 QA6903 QA6904 ML12 ML5511 ML5529 ML4318 ML4319 ML4320 ML4321 ML4322 ML4323 OU4318 OU4319 OU4320 OU4321 OU4322 OU4323 HC4318 HC4319 HC4320 HC4321 HC4322 HC4323 OU4330 OU4620 QA65 QA4409 QA4448 QA4460 QA4461 QA4462 QA4463 QA4464 QA5103 QA5315 QA5516 QA5521 QA5522 QA6021 QA6086',
  // QA4400…: de jugador (puntos, asistencias, rebotes, P+R+A, R+A, P+A, double-double, triples, P+R).
  // Básquet: además, totales/hándicaps de cada cuarto y "extra", alternativos y la escalera de puntos del jugador (QA5543).
  basketball:
    'ML0 ML623 ML624 ML625 OU0 OU623 OU624 OU625 OU640 OU641 OU642 OU660 OU677 HC0 HC623 HC625 HC660 QA626 QA630 QA631 QA632 QA633 QA646 QA4400 QA4402 QA4403 QA4407 QA4408 QA4410 QA4411 QA4872 QA4975 ' +
    'ML2061 ML2063 ML4010 ML4011 ML4012 ML4013 ML4014 ML4022 ML4023 ML4904 ML6171 ML6182 ML6202 ML6205 ML6208 ML6209 ML7052 ML7054 OU35 OU639 OU2061 OU2062 OU2063 OU2125 OU2129 OU6173 OU6190 OU6199 OU7057 OU7058 HC624 HC2061 HC2062 HC2063 HC2125 HC2129 ' +
    'QA634 QA635 QA637 QA644 QA2046 QA2048 QA2201 QA4000 QA4905 QA5383 QA5543 QA6203 QA6204 QA6211 QA6212 QA6213 QA6214 QA6216 QA6231 QA6232 QA7061',
  tennis: 'ML0 ML740 ML741 OU0 OU738 OU743 OU744 HC0 HC738 HC740 HC741 QA60 QA748',
  // Hockey: periodos, totales por equipo y periodo, sin tiempo extra, marcador, último en anotar.
  'ice-hockey': 'ML0 ML1249 ML1254 ML5455 ML7039 OU0 OU1249 OU5121 OU5122 OU5123 OU5124 OU5125 OU5126 OU5449 HC0 QA158 QA5139 QA7029',
  baseball: 'ML0 ML20 ML362 OU0 OU362 HC0 QA38 QA361',
  'american-football': 'ML0 ML471 ML473 OU0 OU471 OU473 HC0 HC471 HC473',
  volleyball: 'ML0 ML462 OU0 OU462 OU463 OU470 HC0 HC462 HC470 QA444',
  handball: 'ML0 ML409 OU0 OU409 HC0 HC409',
  other: 'ML39 OU39 HC39',
};
const ALL_TYPES = [...new Set(Object.values(TYPES_BY_SPORT).join(' ').split(' '))];
const TYPE_CHUNK = 60; // tipos por pedido (la dirección no puede ser muy larga)

// Nombre del deporte en Apuesta Total para cada deporte de Sofascore.
const SPORT_NAMES = {
  football: ['Fútbol'],
  basketball: ['Baloncesto'],
  tennis: ['Tenis'],
  baseball: ['Béisbol'],
  'ice-hockey': ['Ice Hockey', 'Hockey sobre hielo', 'Hockey'],
  'american-football': ['Fútbol Americano'],
  volleyball: ['Voleibol'],
  handball: ['Balonmano'],
  futsal: ['Fútbol Rápido', 'Futsal', 'Fútbol Sala'],
  'table-tennis': ['Tenis de Mesa'],
  esports: ['E-sports+', 'eSports', 'E-Sports'],
  rugby: ['Unión de Rugby', 'Liga de Rugby', 'Rugby'],
  cricket: ['Críquet'],
  mma: ['MMA'],
  darts: ['Dardos'],
  snooker: ['Snooker'],
  badminton: ['Bádminton'],
  waterpolo: ['Waterpolo'],
  'beach-volley': ['Voleibol de playa'],
};

const norm = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();

// Las cuotas exigen una sesión anónima: al abrir la página el sitio entrega
// las cookies `authorization` y `session`. En el navegador se guardan y se
// envían solas; fuera de él (Node) se leen de set-cookie y se mandan como
// encabezados, igual que hace el propio sportsbook.
let sessionHeaders = null;

async function ensureSession(force = false) {
  if (sessionHeaders && !force) return sessionHeaders;
  const resp = await fetch(PAGE, { credentials: 'include', signal: AbortSignal.timeout(25000) });
  const setCookies = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [];
  const jar = {};
  for (const c of setCookies) {
    const pair = c.split(';')[0];
    jar[pair.slice(0, pair.indexOf('='))] = pair.slice(pair.indexOf('=') + 1);
  }
  sessionHeaders = { 'time-area': '01', ...(jar.authorization ? { authorization: jar.authorization, session: jar.session } : {}) };
  return sessionHeaders;
}

const get = async (path, { session = false } = {}) => {
  const headers = session ? await ensureSession() : {};
  try {
    return await fetchData(`${BASE}${path}`, { pageUrl: PAGE, headers });
  } catch (e) {
    if (!session || e.status !== 403) throw e;
    return fetchData(`${BASE}${path}`, { pageUrl: PAGE, headers: await ensureSession(true) }); // sesión vencida
  }
};

// El parámetro `t` solo admite ciertos valores; `hPNl` es el que usa el sportsbook.
const SNAPSHOT_PATHS = ['/api/pulse/snapshot/events?lang=ES-PE&t=hPNl', '/api/pulse/snapshot/events?lang=ES-PE'];
const SNAPSHOT_TTL = 3 * 60000;
let snapshotCache = null;

async function snapshot() {
  if (snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_TTL) return snapshotCache;
  let lastError;
  for (const path of SNAPSHOT_PATHS) {
    try {
      const { data, mode } = await get(path);
      snapshotCache = { at: Date.now(), data: Array.isArray(data) ? data : [], mode };
      return snapshotCache;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError;
}

function toEvent(e) {
  const home = e.Participants?.find((p) => p.VenueRole === 'Home') || e.Participants?.[0];
  const away = e.Participants?.find((p) => p.VenueRole === 'Away') || e.Participants?.[1];
  return {
    source: 'apuestatotal',
    eventId: String(e._id),
    start: e.StartEventDate,
    sport: e.SportName || '',
    league: e.LeagueName || '',
    country: e.RegionName || '',
    topLeague: Boolean(e.IsTopLeague),
    leagueOrder: e.LeagueOrder ?? Infinity,
    live: Boolean(e.IsLive),
    home: home?.Name || '',
    away: away?.Name || '',
  };
}

// Lista ligera de eventos de un deporte (sin cuotas) entre `from` y `to` (ms).
export async function getEventList({ sport = 'football', from = 0, to = Infinity } = {}) {
  const { data, mode } = await snapshot();
  const names = (SPORT_NAMES[sport] || []).map(norm);
  const items = data
    .filter((e) => e.Type === 'Fixture' && !e.IsSuspended && names.includes(norm(e.SportName)))
    .filter((e) => e.StartEventDate >= from && e.StartEventDate <= to)
    .map(toEvent);
  return { mode, items };
}

function toMarket(m) {
  return {
    name: m.Name || m.MarketType?.Name || '',
    type: m.MarketType?._id || '',
    selections: (m.Selections || [])
      .filter((s) => !s.IsDisabled && !s.IsRemoved)
      .map((s) => ({
        name: s.BetslipLine || s.Name || '',
        outcome: s.OutcomeType || '',
        side: s.Side ?? null,
        // Línea del mercado (si el nombre de la selección no la trae).
        line: s.QAParam1 != null && s.QAParam1 !== '' && Number.isFinite(Number(s.QAParam1)) ? Number(s.QAParam1) : null,
        price: Number(s.DisplayOdds?.Decimal ?? s.TrueOdds),
      }))
      .filter((s) => s.price > 1),
  };
}

// Mercados y cuotas de una lista de eventos: { [eventId]: [mercado, ...] }.
export async function getMarkets({ eventIds = [], sport = 'football' } = {}) {
  // Primero los del deporte (los más usados) y luego el resto.
  const own = (TYPES_BY_SPORT[sport] || '').split(' ').filter(Boolean);
  const types = [...new Set([...own, ...ALL_TYPES])];
  const items = {};
  const errors = [];
  const seen = new Set();
  for (let i = 0; i < eventIds.length; i += IDS_PER_REQUEST) {
    const ids = eventIds.slice(i, i + IDS_PER_REQUEST);
    for (let j = 0; j < types.length; j += TYPE_CHUNK) {
      const query = encodeURIComponent(`${ids.join('|')}:${types.slice(j, j + TYPE_CHUNK).join('|')}`);
      try {
        const { data } = await get(`/api/eventlist/eu/markets/all?markets=${query}`, { session: true });
        for (const m of Array.isArray(data) ? data : []) {
          if (m.IsRemoved || m.IsSuspended) continue;
          const key = `${m.EventId}|${m._id ?? `${m.MarketType?._id}|${m.Name}`}`;
          if (seen.has(key)) continue;
          seen.add(key);
          (items[String(m.EventId)] ||= []).push(toMarket(m));
        }
      } catch (e) {
        errors.push(e.message);
      }
    }
  }
  return { items, errors };
}

// Partidos de fútbol de las próximas `hours` horas con sus cuotas (diagnóstico).
export async function getOdds({ hours = 24, limit = 60 } = {}) {
  const now = Date.now();
  const { mode, items } = await getEventList({ sport: 'football', from: now, to: now + hours * 3600000 });
  const events = items
    .filter((e) => !e.live)
    .sort((a, b) => b.topLeague - a.topLeague || a.leagueOrder - b.leagueOrder || a.start - b.start)
    .slice(0, limit);
  const { items: markets, errors } = await getMarkets({ eventIds: events.map((e) => e.eventId), sport: 'football' });
  const withOdds = events.map((e) => ({ ...e, markets: markets[e.eventId] || [] })).filter((e) => e.markets.length);
  return { mode, totalEvents: items.length, items: withOdds, errors };
}

export default {
  id: 'apuestatotal',
  name: 'Apuesta Total',
  role: 'Cuotas (1X2, doble oportunidad, goles, ambos anotan, hándicap)',
  async diagnose() {
    const { mode, totalEvents, items, errors } = await getOdds({ limit: 20 });
    const otherSports = {};
    for (const sport of ['basketball', 'tennis', 'baseball']) {
      const now = Date.now();
      otherSports[sport] = (await getEventList({ sport, from: now, to: now + 86400000 })).items.length;
    }
    return {
      mode,
      count: items.length,
      sample: items.slice(0, 3),
      details: {
        footballEventsNext24h: totalEvents,
        otherSportsNext24h: otherSports,
        marketNames: [...new Set(items.flatMap((e) => e.markets.map((m) => `${m.type} = ${m.name}`)))],
        errors,
      },
    };
  },
};
