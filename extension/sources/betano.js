// Betano Perú: cuotas. Solo responde a conexiones desde Perú, por
// eso se consulta dentro de una pestaña de betano.pe (tu navegador).
// La estructura exacta no se ha podido verificar desde fuera de Perú: el
// parser busca en el JSON cualquier evento con mercados y selecciones con
// precio, y el diagnóstico informa qué encontró para ajustarlo.
import { fetchInTab, runInSiteTab } from '../lib/net.js';
import { findAll, toIso } from '../lib/model.js';

const BASE = 'https://www.betano.pe';
// Ruta de cada deporte de Sofascore en Betano.
const PATHS = {
  football: 'futbol',
  basketball: 'basquetbol', // betano.pe/sport/basquetbol/ (no "baloncesto")
  tennis: 'tenis',
  baseball: 'beisbol',
  'ice-hockey': 'hockey-sobre-hielo',
  'american-football': 'futbol-americano',
  volleyball: 'voleibol',
  handball: 'balonmano',
  'table-tennis': 'tenis-de-mesa',
  esports: 'esports',
  mma: 'mma',
  rugby: 'rugby',
  darts: 'dardos',
  snooker: 'snooker',
  badminton: 'badminton',
  waterpolo: 'waterpolo',
  futsal: 'futsal',
  floorball: 'floorball',
  cricket: 'criquet',
  'aussie-rules': 'futbol-australiano',
  'beach-volley': 'voley-playa',
};
const pageFor = (sport) => `${BASE}/sport/${PATHS[sport] || 'futbol'}/`;
const apiCandidates = (sport) => [
  `${BASE}/api/sport/${PATHS[sport] || 'futbol'}/proximas-24-horas/?req=la,s,stnf,c,mb`,
  `${BASE}/api/sport/${PATHS[sport] || 'futbol'}/?req=la,s,stnf,c,mb`,
];

const priceOf = (s) => Number(s.price ?? s.odds ?? s.decimalOdds);

// Selecciones de un mercado. Los mercados en tabla (tableLayout: Hándicap y
// Total de Puntos de la NBA, Hándicap 1x2 del fútbol...) traen "selections"
// vacío y una fila por línea en tableLayout.rows[].groupSelections[].selections[]
// ("rows[].selections" en los partidos de prueba). La línea es el "handicap" de
// cada selección; si falta, se usa el título de la fila cuando es un número.
export function selectionsOf(m) {
  if (Array.isArray(m?.selections) && m.selections.length) return m.selections;
  const rows = m?.tableLayout?.rows || m?.rows;
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((r) => {
    const sels = Array.isArray(r?.selections) ? r.selections : (r?.groupSelections || []).flatMap((g) => g?.selections || []);
    const line = r?.title != null && String(r.title).trim() !== '' ? Number(r.title) : NaN;
    return sels.filter(Boolean).map((x) => (x.handicap == null && Number.isFinite(line) ? { ...x, handicap: line } : x));
  });
}

function isEvent(o) {
  return Array.isArray(o.markets) && o.markets.some((m) => selectionsOf(m).some((s) => priceOf(s) > 1));
}

// Un mismo mercado puede salir en varias secciones de la pestaña "Todo".
const uniqueMarkets = (list) => {
  const seen = new Set();
  return list.filter((m) => {
    const key = m?.id != null ? `id:${m.id}` : null;
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export function toOdds(e, page) {
  const names = (e.participants || []).map((p) => p.name).filter(Boolean);
  const [home, away] = names.length >= 2 ? names : String(e.name || e.shortName || '').split(/\s+-\s+|\s+vs\.?\s+/i);
  return {
    source: 'betano',
    eventId: String(e.id ?? ''),
    start: toIso(e.startTime ?? e.startDate ?? e.date),
    league: e.leagueName || e.league?.name || '',
    country: e.regionName || e.region?.name || '',
    home: home || '',
    away: away || '',
    url: e.url ? new URL(e.url, page).href : null,
    markets: uniqueMarkets(e.markets)
      .filter((m) => selectionsOf(m).length)
      .map((m) => ({
        name: m.name || m.type || '',
        type: m.type || '',
        // La línea va en el nombre ("Más de 175.5", "Ulm -4.5") y en handicap
        // (respaldo si el nombre no la trae, como "Más de" en las tablas de la NBA).
        selections: selectionsOf(m)
          .map((s) => ({ name: s.name || s.fullName || '', price: priceOf(s), ...(Number.isFinite(Number(s.handicap)) && Number(s.handicap) !== 0 ? { line: Number(s.handicap) } : {}) }))
          .filter((s) => s.price > 1),
      }))
      // Una misma selección dos veces = tabla de varias columnas sin título
      // (p. ej. "Fulham Total de goles" con la columna de cada equipo): no se
      // sabe a quién es cada precio, así que el mercado se deja fuera.
      .filter((m) => new Set(m.selections.map((x) => `${x.name}|${x.line ?? ''}`)).size === m.selections.length),
  };
}

// Corre dentro de la página de Betano: espera a que la web cargue sus datos y
// devuelve el estado inicial incrustado y las respuestas de su API (las anota
// page-hook.js). No puede usar nada de fuera de la función.
async function collectInPage(waitMs) {
  const KEYS = ['initial_state', '__NEXT_DATA__', '__INITIAL_STATE__', '__NUXT__', '__PRELOADED_STATE__', '__APOLLO_STATE__'];
  const end = Date.now() + waitMs;
  const ready = () => KEYS.some((k) => window[k]) || (window.__bdpHook?.responses?.length || 0) > 0;
  while (Date.now() < end && !ready()) await new Promise((r) => setTimeout(r, 500));
  // Bajar por la página hace que la web cargue más ligas; luego se espera a las cuotas.
  for (let i = 0; i < 4; i++) {
    window.scrollTo(0, document.body.scrollHeight);
    await new Promise((r) => setTimeout(r, 800));
  }
  window.scrollTo(0, 0);
  await new Promise((r) => setTimeout(r, 2000));
  const sources = [];
  for (const k of KEYS) {
    if (!window[k]) continue;
    try {
      sources.push({ via: `window.${k}`, data: JSON.parse(JSON.stringify(window[k])) });
    } catch {
      sources.push({ via: `window.${k}`, data: null });
    }
  }
  for (const r of window.__bdpHook?.responses || []) {
    try {
      sources.push({ via: r.url, data: JSON.parse(r.text) });
    } catch {
      // respuesta que no es JSON
    }
  }
  // Enlaces a ligas: /sport/futbol/campeonatos/champions-league/188566/, /sport/basquetbol/ee-uu/ncaa/443g/...
  const links = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('a[href*="/sport/"]')) {
    try {
      const u = new URL(el.href, location.href);
      if (!/^\/sport\/[^/]+\/.+\/\d+g?\/?$/.test(u.pathname) || seen.has(u.pathname)) continue;
      seen.add(u.pathname);
      links.push({ url: u.origin + u.pathname, text: (el.innerText || el.textContent || '').trim().slice(0, 80) });
    } catch {
      // enlace inválido
    }
  }
  return { title: document.title, url: location.href, text: (document.body?.innerText || '').slice(0, 200), hooked: Boolean(window.__bdpHook), sources, links };
}

// Corre dentro de la página de UN partido: además de esperar los datos, abre
// cada pestaña de mercados (Goles, Córners, Tarjetas, Jugadores...) para que
// la web descargue todos los mercados del partido.
async function collectEventInPage(waitMs, maxTabs) {
  const KEYS = ['initial_state', '__NEXT_DATA__', '__INITIAL_STATE__', '__NUXT__', '__PRELOADED_STATE__'];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const end = Date.now() + waitMs;
  const ready = () => KEYS.some((k) => window[k]) || (window.__bdpHook?.responses?.length || 0) > 0;
  while (Date.now() < end && !ready()) await sleep(400);
  await sleep(1500);
  // Pestañas de grupos de mercados: textos cortos en barras de pestañas.
  const visible = (el) => el.offsetParent !== null && el.getBoundingClientRect().width > 0;
  const tabs = [...document.querySelectorAll('[role="tab"], [data-qa*="tab"], [data-qa*="market-group"], [class*="tabs"] button, [class*="tab"] a, nav button')]
    .filter((el) => visible(el) && (el.innerText || '').trim().length > 0 && (el.innerText || '').trim().length < 30)
    .slice(0, maxTabs);
  const clicked = [];
  for (const el of tabs) {
    try {
      el.click();
      clicked.push((el.innerText || '').trim());
      await sleep(900);
    } catch {
      // pestaña que no se puede pulsar
    }
  }
  // Mercados plegados: se despliegan para que carguen sus selecciones.
  for (const el of [...document.querySelectorAll('[aria-expanded="false"]')].filter(visible).slice(0, 60)) {
    try {
      el.click();
    } catch {
      // nada
    }
  }
  await sleep(1500);
  const sources = [];
  for (const k of KEYS) {
    if (!window[k]) continue;
    try {
      sources.push({ via: `window.${k}`, data: JSON.parse(JSON.stringify(window[k])) });
    } catch {
      sources.push({ via: `window.${k}`, data: null });
    }
  }
  for (const r of window.__bdpHook?.responses || []) {
    try {
      sources.push({ via: r.url, data: JSON.parse(r.text) });
    } catch {
      // respuesta que no es JSON
    }
  }
  return { title: document.title, url: location.href, tabs: clicked, sources };
}

// Une los mercados de un mismo partido que llegan por varias vías.
function mergeMarkets(lists) {
  const byKey = new Map();
  for (const m of lists.flat()) {
    const key = `${m.name}|${m.selections.map((s) => s.name).join(',')}`;
    if (!byKey.has(key) || byKey.get(key).selections.length < m.selections.length) byKey.set(key, m);
  }
  return [...byKey.values()];
}

// Mercados de un partido por la API de su página. La respuesta normal trae
// solo la pestaña "Populares" (con todas las líneas de cada mercado); con
// ?bt=<id de la pestaña "Todo"> (13 en fútbol, 6 en básquet, se lee de
// nonBetBuilderTabs) llegan todos. bt=all (el tipo) no sirve: hay que usar el id.
export const allTabOf = (data) => {
  const tabs = [data?.data?.nonBetBuilderTabs, data?.data?.markets].find((t) => Array.isArray(t) && t.some((x) => x?.type)) || [];
  return tabs.find((t) => t?.type === 'all') || null;
};
async function eventFromApi(url) {
  const path = new URL(url).pathname;
  const first = await fetchInTab(`${BASE}/`, apiOf(path));
  const all = allTabOf(first);
  let full = null;
  let note = 'Populares';
  if (all?.id != null && !all.selected) {
    try {
      full = await fetchInTab(`${BASE}/`, apiOf(path, all.id));
      note = all.name || 'Todo';
    } catch (e) {
      note = `Populares (pestaña ${all.name || 'Todo'}: ${e.message})`;
    }
  }
  const events = [first, full].filter(Boolean).map((d) => d?.data?.event).filter((e) => e && Array.isArray(e.markets));
  if (!events.length) return null;
  // Primero los de "Todo"; los de "Populares" que falten se suman (mismo id = mismo mercado).
  const markets = uniqueMarkets([...(events[1]?.markets || []), ...events[0].markets]);
  return { event: { ...events[0], markets }, note };
}

// Todos los mercados de varios partidos: por la API de cada partido y, si no
// responde, abriendo su página y pulsando sus pestañas.
// urls: { clave: url del partido en Betano }. Devuelve { items: { clave: mercados }, notes }.
export async function getEventMarkets({ urls = {}, waitMs = 15000, maxTabs = 25 } = {}) {
  const items = {};
  const notes = [];
  for (const [key, url] of Object.entries(urls)) {
    if (!url || !url.startsWith(BASE)) continue;
    try {
      const r = await eventFromApi(url);
      if (r && isEvent(r.event)) {
        items[key] = toOdds(r.event, url).markets;
        notes.push(`${key}: ${items[key].length} mercados (API, pestaña ${r.note})`);
        continue;
      }
      notes.push(`${key}: la API del partido no trajo mercados; se abre su página`);
    } catch (e) {
      notes.push(`${key}: API del partido: ${e.message}; se abre su página`);
    }
    try {
      const found = await runInSiteTab(url, collectEventInPage, [waitMs, maxTabs], { ownOnly: true, navigate: true });
      const events = [];
      for (const src of found?.sources || []) events.push(...findAll(src.data, isEvent));
      if (!events.length) {
        notes.push(`${key}: sin mercados (${found?.title || url})`);
        continue;
      }
      // El partido de la página es el que tiene más mercados (las otras listas son de partidos relacionados).
      // Las respuestas de cada pestaña pueden traer solo { markets } sin id: se suman al partido.
      const byId = new Map();
      const loose = [];
      for (const e of events) {
        if (e.id == null) loose.push(e);
        else byId.set(String(e.id), [...(byId.get(String(e.id)) || []), e]);
      }
      const size = (list) => list.reduce((n, e) => n + e.markets.length, 0);
      const group = [...byId.values()].sort((a, b) => size(b) - size(a))[0] || [];
      items[key] = mergeMarkets([...group, ...loose].map((e) => toOdds(e, url).markets));
      notes.push(`${key}: ${items[key].length} mercados (pestañas: ${(found.tabs || []).join(', ') || 'ninguna'})`);
    } catch (e) {
      notes.push(`${key}: ${e.message}`);
    }
  }
  return { mode: 'tab', items, notes };
}

// Nombre de Flashscore/Sofascore -> nombre de la liga en Betano, cuando difieren.
const LEAGUE_ALIAS = {
  eurocup: 'eurocopa',
  euroleague: 'euroliga',
  'laliga ea sports': 'laliga',
  'laliga hypermotion': 'segunda division',
  'primera federacion': 'primera division rfef',
  'segunda federacion': 'segunda division rfef',
  'fa cup': 'copa fa',
  'copa de la liga': 'efl cup',
  'carabao cup': 'efl cup',
  'fiba europe cup': 'europe cup',
  'aba league': 'liga adriatica',
  acb: 'liga endesa',
  'lega a': 'serie a',
  lnb: 'pro a',
  'betclic elite': 'pro a',
  'super league': 'superliga',
  'amistosos internacionales': 'amistosos',
  'international friendly games': 'amistosos',
  'uefa nations league': 'liga naciones',
  'admiralbet aba league': 'liga adriatica',
  'laliga 2': 'segunda division',
  'lnb|argentina': 'liga nacional',
  // Varias opciones: vale la que mejor coincida con alguna liga de Betano.
  'saudi professional league': ['saudi pro league', 'pro league', 'liga profesional', 'saudi professional league', 'roshn saudi league', 'saudi league'],
  'jupiler pro league': ['jupiler pro league', 'pro league', 'primera division a', 'first division a'],
  'primavera 1': ['primavera 1', 'primavera', 'campeonato primavera', 'campionato primavera'],
  hnl: ['hnl', 'prva hnl', 'supersport hnl', 'primera division'],
  premiership: ['premiership', 'premier league'],
};

// País en el formato de Betano ("ESTADOS UNIDOS", "USA" -> "ee uu"; Sofascore
// los da en inglés). Regiones internacionales: no se exige el país.
const COUNTRY = {
  'estados unidos': 'ee uu', usa: 'ee uu', 'united states': 'ee uu', spain: 'espana', england: 'inglaterra', italy: 'italia',
  germany: 'alemania', france: 'francia', brazil: 'brasil', netherlands: 'paises bajos', turkey: 'turquia', scotland: 'escocia',
  mexico: 'mexico', belgium: 'belgica', greece: 'grecia', sweden: 'suecia', norway: 'noruega', denmark: 'dinamarca',
  croatia: 'croacia', ukraine: 'ucrania', 'saudi arabia': 'arabia saudi', 'arabia saudita': 'arabia saudi', 'gran bretana': 'reino unido', 'great britain': 'reino unido',
  'united kingdom': 'reino unido', peru: 'peru', colombia: 'colombia', argentina: 'argentina', portugal: 'portugal',
};
const INTL = /^(europa|europe|mundial|world|international|internacional|africa|asia|america|sudamerica|south america|oceania|norte centroamerica y caribe|north central america|campeonatos)$/;
const countryKey = (s) => {
  const k = String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return COUNTRY[k] || k;
};
const STOP_WORDS = new Set(['de', 'del', 'la', 'el', 'y', 'fase', 'liga', 'league', 'campeonatos', 'sport', 'temporada', 'regular', 'clausura', 'apertura', 'cuadrangular', 'grupo', 'playoffs', 'play', 'offs']);
const words = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\bliga\s+(\d)\b/g, 'liga$1') // "Liga 1" = "Liga1"
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter((w) => (w.length > 1 || /\d/.test(w)) && !STOP_WORDS.has(w));

// Qué tan bien una liga de Betano ({ name, region, url }) corresponde a la
// pedida ({ league, country }): 0 si no están todas las palabras del nombre;
// si están, 1, más 0.25 si coincide el país, menos 0.05 por cada palabra de más
// en el nombre de Betano ("Bundesliga" gana a "2. Bundesliga").
export function leagueScore(want, l) {
  const base = String(want.league || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(' - ')[0].trim();
  const wantCountry = countryKey(want.country);
  const alias = want.alias ? base : LEAGUE_ALIAS[`${base}|${wantCountry}`] || LEAGUE_ALIAS[base] || base;
  if (Array.isArray(alias)) return Math.max(0, ...alias.map((league) => leagueScore({ ...want, league, alias: true }, l)));
  const target = words(alias);
  if (!target.length) return 0;
  // Nombre de Betano y su ruta sin el id final (/inglaterra/premier-league/1/ -> inglaterra premier league).
  const path = l.url ? new URL(l.url, BASE).pathname.replace(/\/[0-9]+g?\/?$/, '/') : '';
  const nameWords = words(l.name ?? l.text);
  const have = new Set([...nameWords, ...words(l.region), ...words(path)]);
  if (!target.every((w) => have.has(w))) return 0;
  const extra = nameWords.filter((w) => !target.includes(w)).length;
  const sameCountry = wantCountry && countryKey(l.region) === wantCountry;
  // Liga de un país: Betano tiene que ser del mismo país ("Serie A" de Brasil
  // no es la de Italia), salvo que la región de Betano sea la propia
  // competición ("Euroliga", "Champions League").
  if (wantCountry && !INTL.test(wantCountry) && !sameCountry) {
    const regionWords = words(l.region);
    if (!regionWords.length || !regionWords.every((w) => nameWords.includes(w))) return 0;
  }
  return 1 + (sameCountry ? 0.25 : 0) - 0.05 * extra;
}

const MAX_LEAGUES = 40; // ligas por deporte que se piden a la API
const MAX_MARKET_TYPES = 5; // tipos de mercado extra por liga (más/menos, doble oportunidad, ambos anotan...)
// La API de una liga trae solo el mercado principal; los demás se piden con bt=<tipo>
// (los tipos están en data.parentMarkets[].markets[].type: overunder, doublechance...).
const apiOf = (path, bt = null) => `${BASE}/api${path.startsWith('/') ? path : `/${path}`}${path.endsWith('/') ? '' : '/'}?${bt != null ? `bt=${encodeURIComponent(bt)}&` : ''}req=la,s,stnf,c,mb`;
export const marketTypesOf = (data) =>
  [...new Set((data?.data?.parentMarkets || []).flatMap((p) => (p.markets || []).map((m) => m.type)).filter((t) => typeof t === 'string' && /^[a-z]+$/.test(t)))].filter((t) => t !== 'matchresult');

// Ligas de un deporte según la API de Betano (las que tienen partidos):
// data.topLeagues y data.regionGroups[].regions[].leagues[] -> [{ name, region, url }].
export function leaguesOf(data) {
  const out = new Map();
  const add = (l, region) => {
    if (!l?.url || out.has(l.url)) return;
    out.set(l.url, { name: l.name || '', region: region || l.regionName || '', url: l.url });
  };
  for (const l of data?.topLeagues || []) add(l, l.regionName);
  for (const g of data?.regionGroups || []) for (const r of g.regions || []) for (const l of r.leagues || []) add(l, r.name);
  return [...out.values()];
}

// Elige la liga de Betano de cada liga pedida (nombre y país).
export function chooseLeagues(wanted, list) {
  const chosen = [];
  for (const want of wanted) {
    const best = list.map((l) => ({ l, s: leagueScore(want, l) })).sort((a, b) => b.s - a.s)[0];
    if (best && best.s > 0.5 && !chosen.some((c) => c.url === best.l.url)) chosen.push({ ...best.l, want: want.league });
  }
  return chosen;
}

// Devuelve { via, items } indicando de dónde salieron los datos. La API de
// Betano da la lista de ligas del deporte (/api/sport/<deporte>/) y, por cada
// liga, sus partidos con cuotas (/api/<url de la liga>). leagues: [{ league,
// country }] de los partidos elegidos. Sin ligas (o si la API falla) se usan
// las "tendencias" de la página del deporte.
export async function getOdds({ sport = 'football', leagues = [] } = {}) {
  const page = pageFor(sport);
  const attempts = [];
  const events = new Map();
  const vias = [];
  // Un mismo partido llega en varias respuestas (una por tipo de mercado): se juntan sus mercados.
  const addEvents = (data, label) => {
    const list = findAll(data, isEvent);
    for (const e of list) {
      const key = String(e.id ?? `${e.name}|${e.startTime}`);
      const prev = events.get(key);
      if (!prev) events.set(key, { ...e, markets: [...e.markets] });
      else for (const m of e.markets) if (!prev.markets.some((x) => (x.id != null && x.id === m.id) || (x.name === m.name && x.handicap === m.handicap))) prev.markets.push(m);
    }
    if (label) vias.push(`${label} (${list.length} eventos)`);
  };
  let leaguesInfo = null;
  let all = [];
  const uniq = [...new Map(leagues.map((l) => [`${l.league}|${l.country}`, l])).values()];
  if (uniq.length) {
    try {
      const sportData = await fetchInTab(page, apiOf(`/sport/${PATHS[sport] || 'futbol'}/`));
      all = leaguesOf(sportData?.data);
      const chosen = chooseLeagues(uniq, all);
      // Varias ligas a la vez (antes se abrían solo 12: con 18 ligas de fútbol
      // quedaban fuera la Bundesliga, Bélgica, Croacia...).
      const openLeague = async (l) => {
        try {
          const first = await fetchInTab(page, apiOf(l.url));
          addEvents(first, `${l.name} (${l.region})`);
          for (const bt of marketTypesOf(first).slice(0, MAX_MARKET_TYPES)) {
            try {
              addEvents(await fetchInTab(page, apiOf(l.url, bt)), null);
            } catch (e) {
              attempts.push({ via: `${l.url} bt=${bt}`, error: e.message });
            }
          }
        } catch (e) {
          attempts.push({ via: l.url, error: e.message });
        }
      };
      const queue = chosen.slice(0, MAX_LEAGUES);
      await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
        while (queue.length) await openLeague(queue.shift());
      }));
      if (chosen.length > MAX_LEAGUES) attempts.push({ via: 'ligas', error: `${chosen.length - MAX_LEAGUES} ligas sin abrir (máximo ${MAX_LEAGUES})` });
      leaguesInfo = {
        pedidas: uniq.map((l) => `${l.league} (${l.country})`),
        abiertas: chosen.map((c) => `${c.want} → ${c.name} (${c.region}) ${c.url}`),
        sinLiga: uniq.filter((w) => !chosen.some((c) => c.want === w.league)).map((l) => `${l.league} (${l.country})`),
        ligasEnBetano: all.length,
      };
    } catch (e) {
      attempts.push({ via: 'API de ligas', error: e.message });
    }
  }
  // Tendencias de la página del deporte (también cuando no se pidieron ligas).
  try {
    const found = await runInSiteTab(page, collectInPage, [uniq.length ? 8000 : 20000], { ownOnly: true, navigate: true });
    for (const src of found?.sources || []) addEvents(src.data, src.via.startsWith('http') ? 'tendencias' : src.via);
    if (!events.size)
      attempts.push({
        via: 'página del deporte',
        error: 'sin eventos con cuotas',
        page: { title: found?.title, url: found?.url, text: found?.text, hooked: found?.hooked },
        keys: (found?.sources || []).map((src) => `${src.via}: ${Object.keys(src.data || {}).slice(0, 12).join(', ')}`),
      });
  } catch (e) {
    attempts.push({ via: 'página del deporte', error: e.message, snippet: e.snippet });
  }
  if (events.size) return { mode: 'tab', via: vias.filter((v) => !v.endsWith('(0 eventos)')).join(', '), items: [...events.values()].map((e) => toOdds(e, page)), attempts, leagues: leaguesInfo, links: all };
  for (const url of apiCandidates(sport)) {
    try {
      const data = await fetchInTab(page, url);
      const list = findAll(data, isEvent);
      if (list.length) return { mode: 'tab', via: url, items: list.map((e) => toOdds(e, page)), attempts, leagues: leaguesInfo, links: all };
      attempts.push({ via: url, error: 'sin eventos con cuotas', keys: Object.keys(data || {}).slice(0, 20) });
    } catch (e) {
      attempts.push({ via: url, error: e.message, snippet: e.snippet });
    }
  }
  const err = new Error('No se encontraron cuotas en Betano');
  err.attempts = attempts;
  throw err;
}

export default {
  id: 'betano',
  name: 'Betano',
  role: 'Cuotas (requiere conexión desde Perú)',
  async diagnose() {
    const { mode, via, items, attempts, links = [], leagues } = await getOdds({ leagues: [{ league: 'Champions League', country: 'Europa' }] });
    // Un partido abierto en su página: cuántos mercados trae en total.
    const withUrl = items.find((e) => e.url);
    let event = null;
    if (withUrl) {
      try {
        const r = await getEventMarkets({ urls: { [withUrl.eventId]: withUrl.url } });
        const markets = r.items[withUrl.eventId] || [];
        event = { partido: `${withUrl.home} vs ${withUrl.away}`, mercados: markets.length, nombres: markets.map((m) => m.name).slice(0, 80), notas: r.notes };
      } catch (e) {
        event = { error: e.message };
      }
    }
    return {
      mode,
      count: items.length,
      sample: items.slice(0, 3),
      details: { via, attempts, ligas: leagues, ligasEnBetano: links.slice(0, 80).map((l) => `${l.region} | ${l.name} → ${l.url}`), marketNames: [...new Set(items.flatMap((e) => e.markets.map((m) => m.name)))].slice(0, 30), paginaDelPartido: event },
    };
  },
};
