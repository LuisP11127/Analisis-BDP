// Página principal: une la extensión, las vistas, el análisis y el historial.
import * as ext from './ext.js';
import * as gh from './github.js';
import * as provider from './provider.js';
import * as store from './storage.js';
import * as history from './history.js';
import { analyzeMany } from './analysis/engine.js';
import { DEFAULT_SETTINGS, MARKET_GROUPS } from './analysis/picks.js';
import { addDays, clamp, h, limaToday } from './util.js';
import { ApuestasView } from './views/apuestas.js';
import { PartidosView } from './views/partidos.js';
import { analysisText, renderAnalisis } from './views/analisis.js';
import { RANDOM_MAX, SPORT_FROM, randomText, renderHistorial } from './views/historial.js';
import { renderSelector, selectorText } from './views/selector.js';
import { buildSelector, selectorAnalyses } from './selector.js';
import { buildPriceTest, priceAnalysis } from './price-test.js';
import { priceText, renderPrueba } from './views/prueba.js';

// Ajustes guardados antes de que existiera un grupo de mercados o el rango de cuotas: se migran una sola vez.
function upgradeSettings(saved) {
  const s = { ...DEFAULT_SETTINGS, ...saved };
  if (saved.marketGroups && (saved.marketGroupsVersion || 1) < 2 && !s.marketGroups.includes('jugadores')) s.marketGroups = [...s.marketGroups, 'jugadores'];
  if ((saved.oddsBandVersion || 0) < 1) {
    s.useOddsBand = DEFAULT_SETTINGS.useOddsBand;
    s.minOdds = DEFAULT_SETTINGS.minOdds;
    s.maxOdds = DEFAULT_SETTINGS.maxOdds;
    s.excludePushMarkets = DEFAULT_SETTINGS.excludePushMarkets;
  }
  s.marketGroupsVersion = DEFAULT_SETTINGS.marketGroupsVersion;
  s.oddsBandVersion = DEFAULT_SETTINGS.oddsBandVersion;
  return s;
}

const $ = (sel) => document.querySelector(sel);
const LS = {
  get(key, fallback) {
    try {
      const v = localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // sin almacenamiento local: solo se pierde la preferencia
    }
  },
};

const app = {
  extOk: false,
  storage: { mode: 'lectura', info: null },
  state: {
    date: limaToday(),
    sport: LS.get('bdp:deporte', 'football'),
    source: LS.get('bdp:fuente', null), // 'auto' (datos publicados) o 'sofascore' (extensión)
    events: new Map(), // "fuente|fecha|deporte" -> { status, items, error, withOdds, generated }
    onlyOdds: LS.get('bdp:solo-cuotas', true),
    // Ligas fijadas arriba en Partidos (país|id del torneo), en cualquier día y deporte.
    pinnedLeagues: new Set(LS.get('bdp:ligas-fijadas', [])),
    sortAZ: LS.get('bdp:orden-az', true), // ligas y partidos en orden alfabético (o por importancia y hora)
    selected: new Map(), // id -> evento (del día elegido)
    search: '',
    onlyPending: true,
    expanded: new Set(),
    analyses: { estadistico: null, red_neuronal: null }, // último análisis de cada método
    analysisView: 'estadistico', // método que se ve en la pestaña Análisis
    breakdownMethod: 'estadistico', // método del panel por deporte y tipo de mercado
    breakdownBy: 'mercado', // desglose de cada deporte: mercado o liga
    openLeagues: new Set(), // ligas desplegadas (con sus mercados) en "Por deporte"
    histMethod: 'ambos', // detalle de cada día en Historial: 'ambos' (todos) o un método
    randomN: LS.get('bdp:random-n', 5), // apuestas por sorteo de random bets
    randomDraw: null, // último sorteo, aún sin guardar: { picks, all, pool, methods, requested }
    selector: null, // selector del último análisis: { general, lado, methods, saved... }
    openSelDays: new Set(), // días abiertos en el seguimiento del selector
    priceTest: null, // prueba de precios del último análisis: { picks, compared, saved... }
    openTestDays: new Set(), // días abiertos en el seguimiento de la prueba
    index: null,
    network: null,
    openDays: new Set(),
    openGroups: new Set(), // grupos por nivel abiertos en el detalle de cada día
    dayCache: new Map(),
    localFiles: 0,
    tab: 'partidos',
    settings: upgradeSettings(LS.get('bdp:ajustes', {})),
  },
};

// ---- Utilidades de interfaz ----

let toastTimer;
function toast(text, ms = 3500) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

app.toast = toast;

function busy(title, text = '', fraction = 0) {
  $('#busy').hidden = false;
  $('#busy-title').textContent = title;
  $('#busy-text').textContent = text;
  $('#busy-bar').style.width = `${Math.round(fraction * 100)}%`;
}
const idle = () => ($('#busy').hidden = true);

const views = {};

// Antigüedad de los datos automáticos ("hace 35 min").
app.ago = (iso) => {
  const min = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (!(min >= 0)) return '';
  if (min < 60) return `hace ${min} min`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `hace ${hours} h ${min % 60} min` : `hace ${Math.floor(hours / 24)} d`;
};

// Sin la extensión solo se pueden analizar los partidos automáticos.
app.canAnalyze = () => {
  const sel = [...app.state.selected.values()];
  return sel.length > 0 && (app.extOk || sel.every((e) => provider.isAuto(e.id)));
};

function chip(cls, text, title) {
  const el = document.createElement('span');
  el.className = `chip ${cls}`;
  el.textContent = text;
  el.title = title;
  return el;
}

// Versión de la extensión con todos los mercados de Betano y Flashscore.
const EXT_LATEST = '0.6.1';
function extOutdated(v) {
  if (!v || /prueba/.test(v)) return false;
  const [a, b] = String(v).split('.').map(Number);
  const [x, y] = EXT_LATEST.split('.').map(Number);
  return a < x || (a === x && b < y);
}

function renderHeader() {
  const n = app.state.selected.size;
  $('#sel-count').textContent = `${n} ${n === 1 ? 'partido marcado' : 'partidos marcados'}`;
  for (const id of ['#run-stats', '#run-nn', '#run-both']) $(id).disabled = !app.canAnalyze();
  $('#date').value = app.state.date;
  const { mode } = app.storage;
  $('#ext-status').replaceChildren(
    ...[
      store.isGithub()
        ? chip('ok', 'GitHub ✓', 'El historial se guarda en el repositorio')
        : chip(
            mode === 'local' ? '' : 'warn',
            mode === 'local' ? 'Navegador' : 'Solo lectura',
            'El historial se guarda solo en este navegador. Pega tu token de GitHub en ⚙ Ajustes para verlo en cualquier dispositivo.',
          ),
      app.extOk
        ? extOutdated(app.extVersion)
          ? chip('warn', 'Extensión: actualizar', `Conector v${app.extVersion}: actualízalo (versión ${EXT_LATEST}) para leer los mercados de jugador de Apuesta Total en vivo, todos los mercados de Betano y las estadísticas de Flashscore. Ver extension/README.md`)
          : chip('ok', 'Extensión ✓', `Análisis BDP - Conector v${app.extVersion}: suma Sofascore y Betano`)
        : null,
    ].filter(Boolean),
  );
}

function render() {
  renderHeader();
  if (app.state.tab === 'partidos') views.partidos.render();
  if (app.state.tab === 'analisis') renderAnalisis($('#tab-analisis'), app);
  if (app.state.tab === 'selector') renderSelector($('#tab-selector'), app);
  if (app.state.tab === 'prueba') renderPrueba($('#tab-prueba'), app);
  if (app.state.tab === 'historial') renderHistorial($('#tab-historial'), app);
  if (app.state.tab === 'apuestas') views.apuestas.render();
}

function showTab(tab) {
  app.state.tab = tab;
  for (const b of document.querySelectorAll('.tabs button')) b.classList.toggle('active', b.dataset.tab === tab);
  for (const t of ['partidos', 'analisis', 'selector', 'prueba', 'historial', 'apuestas']) $(`#tab-${t}`).hidden = t !== tab;
  document.body.classList.toggle('tab-apuestas', tab === 'apuestas');
  if (tab === 'apuestas' && views.apuestas.s.status === 'idle') return views.apuestas.load();
  render();
}

app.showTab = (tab) => showTab(tab);

// ---- Partidos y selección ----

const selectionKey = () => `bdp:seleccion:${app.state.date}`;

function loadSelection() {
  app.state.selected = new Map(LS.get(selectionKey(), []).map((e) => [e.id, e]));
}

function saveSelection() {
  LS.set(selectionKey(), [...app.state.selected.values()]);
}

app.toggle = (events, checked) => {
  for (const e of events) checked ? app.state.selected.set(e.id, e) : app.state.selected.delete(e.id);
  saveSelection();
  renderHeader();
  views.partidos.renderChips();
  views.partidos.renderList();
};

app.clearSelection = () => {
  app.state.selected.clear();
  saveSelection();
  render();
};

app.eventsKey = (sport = app.state.sport) => `${app.state.source}|${app.state.date}|${sport}`;

app.setSource = (source) => {
  app.state.source = source;
  LS.set('bdp:fuente', source);
  app.loadSport(app.state.sport);
};

app.togglePinLeague = (key) => {
  const pins = app.state.pinnedLeagues;
  pins.has(key) ? pins.delete(key) : pins.add(key);
  LS.set('bdp:ligas-fijadas', [...pins]);
  views.partidos.renderList();
};

app.setSortAZ = (on) => {
  app.state.sortAZ = on;
  LS.set('bdp:orden-az', on);
  views.partidos.render();
};

app.setOnlyOdds = (on) => {
  app.state.onlyOdds = on;
  LS.set('bdp:solo-cuotas', on);
};

// Partidos automáticos (publicados cada 8 horas): hoy y mañana.
async function loadAuto(sport, force) {
  const day = await provider.loadDay(app.state.date, sport, { force });
  if (!day) {
    const index = provider.cachedIndex();
    return { status: 'nodata', index };
  }
  return { status: 'ok', items: day.events, withOdds: new Set(day.offers.keys()), generated: day.generated };
}

app.loadSport = async (sport, { force = false } = {}) => {
  const { state } = app;
  state.sport = sport;
  LS.set('bdp:deporte', sport);
  const key = app.eventsKey(sport);
  if (state.source === 'sofascore' && !app.extOk) return render();
  if (!force && state.events.get(key)?.status === 'ok') return render();
  state.events.set(key, { status: 'loading' });
  render();
  try {
    if (state.source === 'auto') {
      if (force) await provider.loadIndex({ force: true });
      state.events.set(key, await loadAuto(sport, force));
    } else {
      const { items } = await ext.call('sofascore', 'getSportEvents', { sport, date: state.date }, { timeout: 150000 });
      state.events.set(key, { status: 'ok', items });
    }
    // Actualiza los datos de los partidos ya marcados (estado, marcador).
    // Los que ya empezaron o terminaron no se pueden analizar: se desmarcan.
    for (const e of state.events.get(key).items || []) {
      if (!state.selected.has(e.id)) continue;
      if (e.state === 'pendiente') state.selected.set(e.id, e);
      else state.selected.delete(e.id);
    }
    saveSelection();
  } catch (e) {
    state.events.set(key, { status: 'error', error: e.message });
  }
  if (state.sport === sport) render();
};

function setDate(date) {
  app.state.date = date;
  app.state.expanded.clear();
  loadSelection();
  app.loadSport(app.state.sport);
}
app.setDate = setDate;

// ---- Análisis ----

app.canSave = () => store.canWrite();

const dayIsOpen = (date) => [app.state.openDays, app.state.openSelDays, app.state.openTestDays].some((s) => s.has(date));

// Guarda en el historial los análisis que aún no se guardaron (y el selector
// de esos análisis, con sus dos secciones, y la prueba de precios).
app.saveAnalyses = async (list = Object.values(app.state.analyses)) => {
  const pending = list.filter((a) => a && !a.saved && a.candidates.length);
  if (!pending.length || !store.canWrite()) return;
  const sel = app.state.selector;
  const withSel = sel && !sel.saved && sel.date === pending[0].date && pending.some((a) => a.created === sel.created);
  const test = app.state.priceTest;
  const testRun = test && !test.saved && test.date === pending[0].date && pending.some((a) => a.created === test.created) ? priceAnalysis(test) : null;
  try {
    await history.saveAnalysis(pending, { extra: [...(withSel ? selectorAnalyses(sel) : []), ...(testRun ? [testRun] : [])] });
    for (const a of pending) a.saved = true;
    if (withSel) sel.saved = true;
    if (testRun) test.saved = true;
    app.state.index = await history.loadIndex();
    const { date } = pending[0];
    app.state.dayCache.delete(date);
    if (dayIsOpen(date)) loadDay(date); // el día abierto se vuelve a leer
    const what = pending.length > 1 ? 'Análisis estadístico y de red neuronal guardados' : 'Análisis guardado';
    toast(`${what} ${store.isGithub() ? 'en GitHub' : 'en este navegador'}`);
  } catch (e) {
    toast(`No se pudo guardar: ${e.message}`, 6000);
  }
  render();
};

const RUN_TITLE = { estadistico: 'Análisis estadístico', red_neuronal: 'Análisis con red neuronal', ambos: 'Análisis estadístico y con red neuronal' };

// methods: ['estadistico'], ['red_neuronal'] o ambos. Los datos se piden una
// sola vez y cada método se guarda por separado en el historial.
async function runAnalysis(methods) {
  const events = [...app.state.selected.values()];
  if (!events.length) return;
  const title = RUN_TITLE[methods.length > 1 ? 'ambos' : methods[0]];
  busy(title, 'Preparando…', 0);
  try {
    if (methods.includes('red_neuronal') && !app.state.network) app.state.network = await history.loadNetwork();
    const results = await analyzeMany(events, {
      methods,
      settings: app.state.settings,
      network: app.state.network,
      onProgress: (text, fraction) => busy(title, text, fraction),
    });
    Object.assign(app.state.analyses, results);
    app.state.analysisView = methods[0];
    app.state.selector = await makeSelector(results);
    app.state.priceTest = await makePriceTest(events, results[methods[0]], title);
    // Ya analizados: se desmarcan para que la próxima selección empiece limpia.
    for (const e of events) app.state.selected.delete(e.id);
    saveSelection();
    idle();
    showTab('analisis');
    if (store.canWrite()) {
      busy('Guardando en el historial…', '', 1);
      await app.saveAnalyses(Object.values(results));
    }
  } catch (e) {
    // Dónde falló (archivo y línea), para poder corregirlo con una captura del aviso.
    const at = String(e?.stack || '')
      .split('\n')
      .map((l) => l.match(/([\w-]+\.js):(\d+)/))
      .find(Boolean);
    console.error(e);
    toast(`El análisis falló: ${e.message}${at ? ` (${at[1]}:${at[2]})` : ''}`, 12000);
  } finally {
    idle();
  }
}

// Selector de los análisis recién hechos, con las cifras de "Por deporte"
// (todos los días guardados hasta ahora, de cada método).
async function makeSelector(results) {
  try {
    app.state.index ||= await history.loadIndex();
    const days = Object.fromEntries(Object.entries(app.state.index.days || {}).filter(([d]) => d >= SPORT_FROM));
    const sel = buildSelector(results, history.totals({ days }).methods, app.state.settings);
    return sel && { ...sel, saved: false };
  } catch (e) {
    toast(`No se pudo armar el selector: ${e.message}`, 6000);
    return null;
  }
}

// Prueba de precios de los partidos recién analizados (sin dinero). Si el
// comparador falla, el análisis sigue igual.
async function makePriceTest(events, result, title) {
  try {
    const test = await buildPriceTest(events, result, { onProgress: (i, n) => busy(title, `Prueba de precios: ${i} de ${n} partidos`, 0.98) });
    return test && { ...test, saved: false };
  } catch (e) {
    console.warn(e);
    return null;
  }
}

app.copyPriceTest = async () => {
  try {
    await navigator.clipboard.writeText(priceText(app.state.priceTest));
    toast('Prueba copiada');
  } catch {
    toast('No se pudo copiar');
  }
};

app.toggleTestDay = (date) => {
  const { openTestDays, dayCache } = app.state;
  if (openTestDays.has(date)) openTestDays.delete(date);
  else {
    openTestDays.add(date);
    if (!dayCache.has(date)) loadDay(date);
  }
  render();
};

app.copySelector = async () => {
  try {
    await navigator.clipboard.writeText(selectorText(app.state.selector));
    toast('Selector copiado');
  } catch {
    toast('No se pudo copiar');
  }
};

app.toggleSelDay = (date) => {
  const { openSelDays, dayCache } = app.state;
  if (openSelDays.has(date)) openSelDays.delete(date);
  else {
    openSelDays.add(date);
    if (!dayCache.has(date)) loadDay(date);
  }
  render();
};

app.toggleLeagueRow = (key) => {
  const s = app.state.openLeagues;
  s.has(key) ? s.delete(key) : s.add(key);
  render();
};

app.setBreakdownBy = (by) => {
  app.state.breakdownBy = by;
  render();
};

app.setBreakdown = (method) => {
  app.state.breakdownMethod = method;
  render();
};

app.setHistMethod = (method) => {
  app.state.histMethod = method;
  render();
};

app.setAnalysisView = (method) => {
  app.state.analysisView = method;
  render();
};

app.copyAnalysis = async () => {
  try {
    await navigator.clipboard.writeText(analysisText(app.state.analyses[app.state.analysisView]));
    toast('Picks copiados');
  } catch {
    toast('No se pudo copiar');
  }
};

// ---- Historial ----

app.reloadHistory = async () => {
  try {
    app.state.index = await history.loadIndex({ upgrade: true });
    app.state.network = await history.loadNetwork();
    app.state.dayCache.clear();
    if (store.isGithub()) {
      const paths = await store.localPaths();
      app.state.localFiles = paths.filter((p) => p.startsWith('data/historial/2') || p.startsWith('data/entrenamiento/')).length;
    }
  } catch (e) {
    toast(`No se pudo leer el historial: ${e.message}`, 6000);
  }
  for (const date of new Set([...app.state.openDays, ...app.state.openSelDays, ...app.state.openTestDays])) loadDay(date);
  if (views.apuestas?.s.walletLoaded) await views.apuestas.loadWallet(); // saldo y apuestas demo al día
  render();
};

async function loadDay(date) {
  try {
    app.state.dayCache.set(date, await store.read(history.dayPath(date)));
  } catch (e) {
    app.state.dayCache.set(date, null);
    toast(e.message);
  }
  if (['historial', 'selector', 'prueba'].includes(app.state.tab)) render();
}

app.toggleDay = (date) => {
  const { openDays, dayCache } = app.state;
  if (openDays.has(date)) openDays.delete(date);
  else {
    openDays.add(date);
    if (!dayCache.has(date)) loadDay(date);
  }
  render();
};

// ---- Random bets ----

// Sortea n apuestas entre los picks de todos los análisis guardados.
app.drawRandom = async (value) => {
  const n = Math.round(clamp(Number(value) || 1, 1, RANDOM_MAX));
  app.state.randomN = n;
  LS.set('bdp:random-n', n);
  busy('Random bets', 'Leyendo los análisis guardados…', 0.4);
  try {
    const all = await history.randomPool();
    app.state.randomDraw = { requested: n, all, pool: all.length, methods: [...new Set(all.flatMap((p) => p.methods))], picks: history.drawRandom(all, n) };
  } catch (e) {
    toast(`No se pudo sortear: ${e.message}`, 6000);
  } finally {
    idle();
  }
  render();
};

// Otro sorteo con las mismas apuestas disponibles (sin las que ya empezaron).
app.redrawRandom = () => {
  const d = app.state.randomDraw;
  if (!d) return;
  const all = d.all.filter((p) => p.start > Date.now());
  app.state.randomDraw = { ...d, all, pool: all.length, picks: history.drawRandom(all, d.requested) };
  render();
};

app.closeRandom = () => {
  app.state.randomDraw = null;
  render();
};

app.copyRandom = async () => {
  try {
    await navigator.clipboard.writeText(randomText(app.state.randomDraw));
    toast('Apuestas copiadas');
  } catch {
    toast('No se pudo copiar');
  }
};

// Guarda el sorteo en el historial: se liquida y se sigue como los otros análisis.
app.saveRandom = async () => {
  const d = app.state.randomDraw;
  if (!d?.picks.length || !store.canWrite()) return;
  busy('Guardando random bets…', '', 1);
  try {
    const r = await history.saveRandomDraw(d.picks, { requested: d.requested, pool: d.pool });
    app.state.randomDraw = null;
    app.state.index = await history.loadIndex();
    for (const date of r.dates) {
      app.state.dayCache.delete(date);
      if (app.state.openDays.has(date)) loadDay(date);
    }
    const missing = d.picks.length - r.saved;
    toast(
      r.saved
        ? `${r.saved} random bets guardadas ${store.isGithub() ? 'en GitHub' : 'en este navegador'}${missing ? ` (${missing} ya empezaron o ya estaban en otro sorteo)` : ''}`
        : 'No se guardó nada: esos partidos ya empezaron o ya estaban en otro sorteo',
      6000,
    );
  } catch (e) {
    toast(`No se pudo guardar: ${e.message}`, 6000);
  } finally {
    idle();
  }
  render();
};

app.updateResults = async () => {
  busy('Actualizando resultados', 'Preparando…', 0);
  try {
    const r = await history.updateResults({ onProgress: (text, f) => busy('Actualizando resultados', text, f) });
    await app.reloadHistory();
    const parts = [
      r.checked ? `Resultados: ${r.resolved} apuestas liquidadas` : 'No hay partidos terminados pendientes de liquidar',
      r.demo ? `${r.demo} apuestas demo liquidadas` : '',
      r.network ? (r.network.reason ? `red neuronal: ${r.network.reason.toLowerCase()}` : `red neuronal reentrenada con ${r.network.samples} resultados`) : '',
      r.skipped ? `${r.skipped} partidos de Sofascore esperan a la extensión` : '',
    ];
    toast(parts.filter(Boolean).join(' · '), 7000);
  } catch (e) {
    toast(`No se pudieron actualizar: ${e.message}`, 7000);
  } finally {
    idle();
  }
};

app.retrain = async () => {
  busy('Reentrenando la red neuronal', 'Leyendo resultados…', 0.3);
  try {
    app.state.network = await history.trainNetwork();
    toast(app.state.network.trained ? 'Red neuronal reentrenada' : app.state.network.meta.reason || 'La red aún no mejora al análisis estadístico');
  } catch (e) {
    toast(`No se pudo reentrenar: ${e.message}`, 6000);
  } finally {
    idle();
    render();
  }
};

app.uploadLocal = async () => {
  busy('Subiendo a GitHub', '', 0);
  try {
    const r = await history.uploadLocalToGithub({ onProgress: (text, f) => busy('Subiendo a GitHub', text, f) });
    toast(`${r.files} archivos subidos a GitHub`);
    await app.reloadHistory();
  } catch (e) {
    toast(e.message, 6000);
  } finally {
    idle();
  }
};

// ---- Ajustes ----

function syncOddsBandInputs() {
  const f = $('#settings-form');
  const off = !f.useOddsBand.checked;
  f.minOdds.disabled = off;
  f.maxOdds.disabled = off;
}

function openSettings() {
  const s = app.state.settings;
  const f = $('#settings-form');
  f.alta.value = Math.round(s.alta * 100);
  f.moderadaAlta.value = Math.round(s.moderadaAlta * 100);
  f.moderada.value = Math.round(s.moderada * 100);
  f.useOddsBand.checked = s.useOddsBand !== false;
  f.minOdds.value = s.minOdds ?? DEFAULT_SETTINGS.minOdds;
  f.maxOdds.value = s.maxOdds ?? DEFAULT_SETTINGS.maxOdds;
  f.excludePushMarkets.checked = s.excludePushMarkets !== false;
  syncOddsBandInputs();
  f.comboTargets.value = s.comboTargets.join(', ');
  f.comboMinProb.value = Math.round(s.comboMinProb * 100);
  f.comboMaxLegs.value = s.comboMaxLegs;
  const groups = s.marketGroups || DEFAULT_SETTINGS.marketGroups;
  $('#market-groups').replaceChildren(
    ...MARKET_GROUPS.map((g) => h('label', { class: 'check' }, h('input', { type: 'checkbox', name: 'marketGroup', value: g.id, checked: groups.includes(g.id) }), ` ${g.name}`)),
  );
  f.betanoAllMarkets.checked = s.betanoAllMarkets !== false;
  f.ghToken.value = '';
  renderGithubStatus();
  $('#settings').showModal();
}

// ---- Token de GitHub en el navegador ----

function renderGithubStatus(text) {
  const el = $('#gh-status');
  const { mode, info, tokenError } = app.storage;
  el.className = 'note';
  if (text) el.textContent = text;
  else if (mode === 'github-web') {
    el.textContent = `Conectado a ${info.repo} (rama ${info.branch}). El historial se guarda en GitHub.`;
    el.className = 'note ok';
  } else if (tokenError) {
    el.textContent = `El token guardado no funciona: ${tokenError}.`;
    el.className = 'note err';
  } else if (mode === 'github') el.textContent = 'Guardando en GitHub con el token de la extensión. Pega aquí un token para usarlo también en el celular.';
  else el.textContent = 'Sin token: el historial se guarda solo en este navegador.';
  $('#gh-forget').hidden = !gh.hasToken();
}

async function saveToken() {
  const input = $('#settings-form').ghToken;
  const token = input.value.trim();
  if (!token) return renderGithubStatus('Pega el token primero.');
  renderGithubStatus('Probando el token…');
  try {
    gh.setConfig({ token });
  } catch (e) {
    return renderGithubStatus(e.message);
  }
  app.storage = await store.init();
  input.value = '';
  renderGithubStatus();
  if (app.storage.mode === 'github-web') toast('Token guardado: el historial se guarda en GitHub');
  await app.reloadHistory();
}

async function forgetToken() {
  gh.forget();
  app.storage = await store.init();
  renderGithubStatus();
  toast('Token borrado de este navegador');
  await app.reloadHistory();
}

function closeSettings(action) {
  const f = $('#settings-form');
  if (action === 'reset') app.state.settings = { ...DEFAULT_SETTINGS };
  if (action === 'save') {
    const targets = f.comboTargets.value
      .split(/[,;\s]+/)
      .map(Number)
      .filter((x) => x > 1);
    const next = {
      alta: Number(f.alta.value) / 100,
      moderadaAlta: Number(f.moderadaAlta.value) / 100,
      moderada: Number(f.moderada.value) / 100,
      useOddsBand: f.useOddsBand.checked,
      minOdds: Number(f.minOdds.value) || DEFAULT_SETTINGS.minOdds,
      maxOdds: Number(f.maxOdds.value) || DEFAULT_SETTINGS.maxOdds,
      excludePushMarkets: f.excludePushMarkets.checked,
      comboTargets: targets.length ? targets : DEFAULT_SETTINGS.comboTargets,
      comboMinProb: Number(f.comboMinProb.value) / 100,
      comboMaxLegs: Math.round(Number(f.comboMaxLegs.value)),
      marketGroups: [...f.querySelectorAll('input[name=marketGroup]:checked')].map((x) => x.value),
      marketGroupsVersion: DEFAULT_SETTINGS.marketGroupsVersion,
      oddsBandVersion: DEFAULT_SETTINGS.oddsBandVersion,
      betanoAllMarkets: f.betanoAllMarkets.checked,
    };
    if (!next.marketGroups.length) {
      toast('Elige al menos un tipo de mercado para los picks', 6000);
      return;
    }
    if (!(next.alta > next.moderadaAlta && next.moderadaAlta > next.moderada)) {
      toast('Los niveles deben ir de mayor a menor: alta > moderada-alta > moderada', 6000);
      return;
    }
    if (next.useOddsBand && !(next.minOdds > 1 && next.maxOdds > next.minOdds)) {
      toast('En el rango de cuotas, la cuota máxima debe ser mayor que la mínima', 6000);
      return;
    }
    app.state.settings = next;
  }
  LS.set('bdp:ajustes', app.state.settings);
  if (action !== 'cancel') toast('Ajustes guardados. Se aplican en el próximo análisis.');
}

// ---- Inicio ----

async function init() {
  views.partidos = new PartidosView($('#tab-partidos'), app);
  views.apuestas = new ApuestasView($('#tab-apuestas'), app);
  for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => showTab(b.dataset.tab));
  $('#date').addEventListener('change', (e) => e.target.value && setDate(e.target.value));
  $('#prev-day').addEventListener('click', () => setDate(addDays(app.state.date, -1)));
  $('#next-day').addEventListener('click', () => setDate(addDays(app.state.date, 1)));
  $('#today').addEventListener('click', () => setDate(limaToday()));
  $('#run-stats').addEventListener('click', () => runAnalysis(['estadistico']));
  $('#run-nn').addEventListener('click', () => runAnalysis(['red_neuronal']));
  $('#run-both').addEventListener('click', () => runAnalysis(['estadistico', 'red_neuronal']));
  $('#open-settings').addEventListener('click', openSettings);
  $('#settings-form').useOddsBand.addEventListener('change', syncOddsBandInputs);
  $('#settings').addEventListener('close', () => closeSettings($('#settings').returnValue));

  $('#gh-save').addEventListener('click', saveToken);
  $('#gh-forget').addEventListener('click', forgetToken);

  loadSelection();
  renderHeader();
  const info = await ext.detect();
  app.extOk = Boolean(info);
  app.extVersion = info?.version;
  // Sin extensión (p. ej. en el celular) se usan los datos automáticos.
  if (!app.state.source) app.state.source = app.extOk ? 'sofascore' : 'auto';
  if (app.state.source === 'sofascore' && !app.extOk) app.state.source = 'auto';
  app.storage = await store.init();
  if (app.storage.tokenError) toast(`El token de GitHub no funciona: ${app.storage.tokenError}. Revísalo en ⚙ Ajustes.`, 8000);
  render();
  app.loadSport(app.state.sport);
  await app.reloadHistory();
}

init();
