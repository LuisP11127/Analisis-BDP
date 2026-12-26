// Prueba de punta a punta de la página: con la extensión simulada (PC) y sin
// extensión, con datos automáticos y token de GitHub simulados (celular).
// Uso: NODE_PATH=$(npm root -g) node tests/e2e/run.cjs [carpeta-capturas]
// Requiere Playwright (con Chromium) y Python 3 para servir docs/.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'tests/e2e/capturas'));
const PORT = 8123;
const URL = `http://localhost:${PORT}/`;
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-extension.js'), 'utf8');

const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? 'OK ' : 'FALLA'} ${name}${detail ? ` — ${detail}` : ''}`);
}

// ---- Datos automáticos (data/fuente) y API de GitHub simulados ----

async function fixtures() {
  const { compactDay, compactResult } = await import(pathToFileURL(path.join(ROOT, 'docs/js/data-format.js')).href);
  const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
  const next = new Date(`${DAY}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  const TOMORROW = next.toISOString().slice(0, 10);
  const at = (h) => Date.parse(`${DAY}T05:00:00Z`) + h * 3600000;
  const ev = (id, league, country, alpha2, priority, home, away, hour) => ({
    id: `fs:${id}`,
    sport: 'football',
    start: at(hour),
    tournament: { id: league.toLowerCase().replace(/\W+/g, '-'), name: league, priority },
    category: { name: country, alpha2 },
    home: { id: `${id}h`, pid: `${id}H`, name: home },
    away: { id: `${id}a`, pid: `${id}A`, name: away },
    state: 'pendiente',
    score: null,
  });
  const events = [
    ev('e1', 'Liga 1', 'PERÚ', 'PE', 990, 'Alianza Lima', 'Sporting Cristal', 13),
    ev('e2', 'Liga 1', 'PERÚ', 'PE', 990, 'Universitario', 'Melgar', 15),
    ev('e3', 'Liga 1', 'PERÚ', 'PE', 990, 'Cienciano', 'ADT', 18),
    ev('e4', 'Premier League', 'INGLATERRA', 'EN', 1000, 'Arsenal', 'Chelsea', 11),
  ];
  const last = (goals) => goals.map(([gf, ga], i) => ({ start: at(-24 * (i + 3)), home: i % 2 === 0, gf, ga, r: gf > ga ? 'W' : gf < ga ? 'L' : 'D' }));
  const strong = last([[3, 0], [2, 1], [2, 0], [1, 1], [3, 1], [2, 0], [1, 0], [2, 2], [4, 1], [2, 1]]);
  const weak = last([[0, 2], [1, 1], [0, 1], [1, 3], [0, 0], [1, 2], [0, 2], [2, 2], [0, 1], [1, 2]]);
  const o = (market, sel, line, price) => ({ source: 'apuestatotal', market, sel, line, price });
  const book = (h, d, a, x2, ou25 = 1.8) => [
    o('1X2', 'home', null, h),
    o('1X2', 'draw', null, d),
    o('1X2', 'away', null, a),
    o('DC', '1X', null, 1.12),
    o('DC', 'X2', null, x2),
    o('OU', 'over', 2.5, ou25),
    o('OU', 'under', 2.5, 2.05),
    o('OU', 'over', 1.5, 1.25),
    o('OU', 'under', 1.5, 3.6),
  ];
  const football = compactDay({
    date: DAY,
    sport: 'football',
    generated: new Date(Date.now() - 35 * 60000).toISOString(),
    events,
    offers: { 'fs:e1': book(1.42, 4.4, 7.2, 2.75), 'fs:e2': book(1.28, 5.0, 8.5, 3.2, 1.65), 'fs:e4': book(1.45, 4.3, 6.8, 2.65) },
    details: Object.fromEntries(['e1', 'e2', 'e4'].map((id) => [`fs:${id}`, { lastHome: strong, lastAway: weak, h2h: { homeWins: 4, draws: 1, awayWins: 1 } }])),
  });
  const generated = football.generated;
  const files = {
    'indice.json': { generated, today: DAY, days: { [DAY]: { football: { events: 4, withOdds: 3 }, basketball: { events: 1, withOdds: 0 } }, [TOMORROW]: {} } },
    [`${DAY}/football.json`]: football,
    [`${DAY}/basketball.json`]: compactDay({
      date: DAY,
      sport: 'basketball',
      generated,
      events: [{ ...ev('b1', 'NBA', 'EE. UU.', 'US', 1000, 'Lakers', 'Celtics', 20), sport: 'basketball' }],
    }),
    'noticias.json': {
      generated,
      items: [
        ['espn', 'Alianza Lima pierde a su arquero por lesión', '', Math.round(at(-10) / 1000), 'soccer'],
        ['flashscore', 'Universitario recupera a dos titulares', '', Math.round(at(-5) / 1000), 'soccer'],
      ],
    },
    [`resultados/${DAY}.json`]: {
      'fs:e1': compactResult({ state: 'finalizado', score: { home: 2, away: 0 } }),
      'fs:e2': compactResult({ state: 'finalizado', score: { home: 0, away: 1 } }),
      'fs:e4': compactResult({ state: 'finalizado', score: { home: 3, away: 1 } }),
    },
  };
  return { DAY, files };
}

// Un partido publicado (Apuesta Total) que también está en el Betano de la extensión simulada.
async function betanoDay() {
  const { compactDay } = await import(pathToFileURL(path.join(ROOT, 'docs/js/data-format.js')).href);
  const DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
  const ev = { id: 'fs:b1', sport: 'football', start: Date.parse(`${DAY}T05:00:00Z`) + 13 * 3600000, tournament: { id: 'premier-league', name: 'Premier League', priority: 1000 }, category: { name: 'INGLATERRA', alpha2: 'EN' }, home: { id: 'b1h', name: 'Arsenal' }, away: { id: 'b1a', name: 'Chelsea' }, state: 'pendiente', score: null };
  const o = (sel, price) => ({ source: 'apuestatotal', market: '1X2', sel, line: null, price });
  const football = compactDay({ date: DAY, sport: 'football', generated: new Date().toISOString(), events: [ev], offers: { 'fs:b1': [o('home', 1.5), o('draw', 4.2), o('away', 6)] } });
  return { DAY, files: { 'indice.json': { generated: football.generated, today: DAY, days: { [DAY]: { football: { events: 1, withOdds: 1 } } } }, [`${DAY}/football.json`]: football } };
}

const toastIs = (page, re) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#toast').textContent), re.source, { timeout: 20000 });
// Apuesta del boleto: borra el aviso anterior y espera el de esta apuesta.
async function placeBet(page) {
  await page.evaluate(() => (document.querySelector('#toast').textContent = ''));
  await page.click('.sb-place');
  await toastIs(page, /realizada|No se|Saldo insuficiente/);
}

// Comparador de cuotas de Flashscore: Betano (660) y cuatro casas más. En
// Alianza–Cristal y Arsenal–Chelsea, Betano paga más que las otras por «más de
// 2.5 goles»; en el primero, también por el local. De Universitario no hay cuotas.
function comparatorMock(context) {
  const asked = [];
  context.route('https://global.ds.lsapp.eu/**', (route) => {
    const id = new globalThis.URL(route.request().url()).searchParams.get('eventId');
    asked.push(id);
    const x = (o) => ({ eventParticipantId: null, handicap: null, selection: null, bothTeamsToScore: null, active: true, ...o, value: String(o.value) });
    const ou = (over, under) => ['OVER_UNDER', [x({ selection: 'OVER', handicap: { value: '2.5' }, value: over }), x({ selection: 'UNDER', handicap: { value: '2.5' }, value: under })]];
    const win = (h, d, a) => ['HOME_DRAW_AWAY', [x({ eventParticipantId: `${id}H`, value: h }), x({ eventParticipantId: `${id}A`, value: a }), x({ value: d })]];
    const refs = { 16: [ou(1.72, 2.1), win(1.28, 5.8, 11)], 43: [ou(1.7, 2.1), win(1.27, 5.8, 11)], 417: [ou(1.74, 2.12), win(1.28, 6, 11.5)], 532: [ou(1.71, 2.08), win(1.27, 5.7, 11)] };
    const own = { e1: [ou(1.95, 1.85), win(1.33, 5.5, 9)], e4: [ou(1.9, 1.88), win(1.25, 5.5, 10)] }[id];
    const odds = own ? Object.entries({ ...refs, 660: own }).flatMap(([b, ms]) => ms.map(([bettingType, items]) => ({ bookmakerId: Number(b), bettingType, bettingScope: 'FULL_TIME', odds: items }))) : [];
    route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { findOddsByEventId: { odds } } }) });
  });
  return asked;
}

// API de contenidos de GitHub en memoria.
const BIG_FILE = 3000; // en la prueba, los archivos de más de 3 KB se tratan como los de más de 1 MB
function githubMock(context) {
  const files = new Map();
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS' };
  let sha = 0;
  context.route('https://api.github.com/**', async (route) => {
    const req = route.request();
    const url = new globalThis.URL(req.url());
    const json = (status, body) => route.fulfill({ status, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (req.headers().authorization !== 'Bearer github_pat_prueba') return json(401, { message: 'Bad credentials' });
    if (url.pathname === '/repos/LuisP11127/Analisis-BDP') return json(200, { permissions: { push: true } });
    const blob = url.pathname.match(/^\/repos\/LuisP11127\/Analisis-BDP\/git\/blobs\/(.+)$/);
    if (blob) {
      const f = [...files.values()].find((x) => x.sha === blob[1]);
      return f ? json(200, { content: Buffer.from(f.text).toString('base64'), encoding: 'base64', sha: f.sha }) : json(404, { message: 'Not Found' });
    }
    const m = url.pathname.match(/^\/repos\/LuisP11127\/Analisis-BDP\/contents\/(.+)$/);
    if (!m) return json(404, {});
    const file = decodeURIComponent(m[1]);
    if (req.method() === 'PUT') {
      const body = JSON.parse(req.postData());
      files.set(file, { text: Buffer.from(body.content, 'base64').toString('utf8'), sha: `s${++sha}` });
      return json(200, { content: { sha: files.get(file).sha } });
    }
    const f = files.get(file);
    if (!f) return json(404, { message: 'Not Found' });
    // Como GitHub con los archivos de más de 1 MB: sin contenido; se lee el blob.
    if (f.text.length > BIG_FILE) return json(200, { content: '', encoding: 'none', sha: f.sha, size: f.text.length });
    return json(200, { content: Buffer.from(f.text).toString('base64'), encoding: 'base64', sha: f.sha });
  });
  return files;
}

async function withoutExtension(browser, errors) {
  const { DAY, files } = await fixtures();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'es-PE', timezoneId: 'America/Lima', isMobile: true, hasTouch: true });
  await context.route('**/data/fuente/**', (route) => {
    const rel = new globalThis.URL(route.request().url()).pathname.split('/data/fuente/')[1];
    return files[rel] ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(files[rel]) }) : route.fulfill({ status: 404, body: '' });
  });
  const repo = githubMock(context);
  const asked = comparatorMock(context);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`(sin extensión) ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && !m.text().includes('401') && errors.push(`(sin extensión) ${m.text()}`));

  await page.goto(URL);
  await page.waitForSelector('.league');
  check('sin extensión usa los datos automáticos', (await page.textContent('.segmented button.active')) === 'Automático');
  check('sin extensión la fuente Sofascore está desactivada', await page.$eval('.segmented button:has-text("Sofascore")', (b) => b.disabled));
  check('muestra cuándo se actualizaron los datos', (await page.textContent('.source-bar')).includes('hace 35 min'), await page.textContent('.source-bar'));
  const leagues = await page.$$eval('.league .name', (els) => els.map((e) => e.textContent));
  check('ligas automáticas ordenadas por importancia', leagues.join(',') === 'Premier League,Liga 1', leagues.join(', '));
  await page.click('.league:has-text("Liga 1") .league-title');
  const shown = await page.$$eval('.league:has-text("Liga 1") .match', (els) => els.length);
  check('"Solo con cuotas" oculta los partidos sin cuotas', shown === 2 && (await page.$$('.odds-badge')).length === 2, `${shown} partidos`);
  const chips = await page.$$eval('.sport', (els) => els.map((e) => e.textContent));
  check('solo muestra los deportes publicados', chips.length === 2 && chips[0].includes('Fútbol'), chips.join(' | '));
  await page.screenshot({ path: path.join(OUT, '6-celular-automatico.png'), fullPage: false });

  // Historial anterior (para el selector): en la Premier el resultado acierta 90%
  // (directa) y en la Liga 1, 17% (inversa); por lado, el local de la Liga 1
  // acierta 90% en el estadístico y el de la Premier, 80% en la red neuronal.
  const S = (won, lost) => ({ n: won + lost, won, lost, void: 0, pending: 0, profit: 0, staked: won + lost });
  const PL = 'Premier League|INGLATERRA';
  const L1 = 'Liga 1|PERÚ';
  const pastMethod = (pl, l1, sides) => ({
    ...S(pl[0] + l1[0], pl[1] + l1[1]),
    byLevel: { alta: S(pl[0] + l1[0], pl[1] + l1[1]) },
    combos: S(0, 0),
    bySport: { football: S(pl[0] + l1[0], pl[1] + l1[1]) },
    byMarket: { resultado: S(pl[0] + l1[0], pl[1] + l1[1]) },
    bySportMarket: { football: { resultado: S(pl[0] + l1[0], pl[1] + l1[1]) } },
    bySportLeague: { football: { [PL]: S(...pl), [L1]: S(...l1) } },
    bySportLeagueMarket: { football: { [PL]: { resultado: S(...pl) }, [L1]: { resultado: S(...l1) } } },
    bySportLeagueSide: { football: sides },
  });
  const est = pastMethod([9, 1], [2, 10], { [PL]: { resultado: { home: S(5, 5) } }, [L1]: { resultado: { home: S(9, 1), away: S(0, 2) } } });
  const rnPast = pastMethod([8, 2], [0, 0], { [PL]: { resultado: { home: S(8, 2) } } });
  const { byLevel: _l, combos: _c, bySport: _s, byMarket: _m, bySportMarket: _sm, bySportLeague: _sl, bySportLeagueMarket: _slm, bySportLeagueSide: _sls, ...plainEst } = est;
  const PAST = '2026-12-02';
  repo.set('docs/data/historial/index.json', {
    text: JSON.stringify({ days: { [PAST]: { ...S(19, 13), v: 8, byLevel: { alta: S(19, 13) }, byMethod: { estadistico: plainEst }, combos: S(0, 0), methods: { estadistico: est, red_neuronal: rnPast }, pendingAll: 0 } }, updated: null }),
    sha: 'pasado',
  });

  // Token de GitHub y controles opcionales de rango de cuotas (1.35 a 1.75) en Ajustes
  await page.click('#open-settings');
  const bandUi = await page.evaluate(() => {
    const f = document.querySelector('#settings-form');
    const init = { on: f.useOddsBand.checked, min: f.minOdds.value, max: f.maxOdds.value, noPush: f.excludePushMarkets.checked, dis: f.maxOdds.disabled };
    f.useOddsBand.click();
    const afterOff = f.minOdds.disabled && f.maxOdds.disabled;
    f.useOddsBand.click();
    return { ...init, afterOff, backOn: !f.maxOdds.disabled };
  });
  check('ajustes: rango opcional 1.35–1.75 y exclusión de nulas activos por defecto y desactivables', bandUi.on && bandUi.min === '1.35' && bandUi.max === '1.75' && bandUi.noPush && !bandUi.dis && bandUi.afterOff && bandUi.backOn, JSON.stringify(bandUi));
  await page.fill('input[name="ghToken"]', 'github_pat_prueba');
  await page.click('#gh-save');
  await page.waitForFunction(() => document.querySelector('#gh-status').textContent.includes('Conectado'), null, { timeout: 10000 });
  check('el token de GitHub se guarda y se prueba', true);
  await page.click('#settings button[value="cancel"]');
  check('indica que guarda en GitHub', (await page.textContent('#ext-status')).includes('GitHub'));

  // Análisis sin extensión
  await page.click('.league:has-text("Premier League") .league-head input');
  await page.click('.league:has-text("Liga 1") .league-head input');
  check('sin extensión se puede analizar', !(await page.$eval('#run-both', (b) => b.disabled)));
  check('en el celular los botones usan nombres cortos', (await page.innerText('#run-both')).trim() === 'Ambos');
  // A la 1:00 de Lima: la prueba de precios solo toma partidos que aún no empiezan.
  await page.evaluate((t) => {
    window.realNow = Date.now.bind(Date);
    Date.now = () => t;
  }, Date.parse(`${DAY}T06:00:00Z`));
  await page.click('#run-both');
  await page.waitForSelector('#tab-analisis .summary h2', { timeout: 30000 });
  await page.waitForSelector('.chip:has-text("Guardado en el historial")', { timeout: 30000 });
  await page.evaluate(() => (Date.now = window.realNow));
  const summary = await page.textContent('#tab-analisis .summary');
  check('analiza con estadísticas y cuotas publicadas', summary.includes('3 partidos analizados') && /Flashscore · 3 partidos/.test(summary) && /Apuesta Total · 3 partidos \(publicadas\)/.test(summary), summary.slice(0, 200));
  const cards = await page.$$('#tab-analisis .card');
  check('hay picks con datos automáticos', cards.length > 0, `${cards.length} tarjetas`);
  check('guarda el análisis en GitHub', repo.has(`docs/data/historial/${DAY}.json`) && repo.has('docs/data/historial/index.json'), [...repo.keys()].join(', '));
  const saved = JSON.parse(repo.get(`docs/data/historial/${DAY}.json`).text).analyses.map((a) => a.method).filter((m) => !m.startsWith('selector') && m !== 'precio');
  check('"Ambos" guarda los dos análisis por separado', saved.sort().join() === 'estadistico,red_neuronal', saved.join(', '));
  check('"Ambos" compara los dos con los mismos partidos', (await page.textContent('#tab-analisis .compare')).includes('Coinciden'));
  await page.click('#tab-analisis .segmented button:has-text("Red neuronal")');
  check('muestra el análisis con red neuronal', (await page.textContent('#tab-analisis .summary h2')) === 'Análisis con red neuronal');
  await page.screenshot({ path: path.join(OUT, '7-celular-analisis.png'), fullPage: false });

  // Selector: con el historial anterior
  await page.click('#tab-analisis button:has-text("Selector:")');
  await page.waitForSelector('#tab-selector .sel-sections');
  const secs = await page.$$eval('#tab-selector .sel-sections .panel', (els) => els.map((e) => ({ title: e.querySelector('h3').textContent, items: [...e.querySelectorAll('.sel-item')].map((li) => li.textContent) })));
  const [gen, lado] = secs;
  check(
    'selector general: directa en la Premier e inversa exacta (DC X2) en la Liga 1',
    gen.items.length === 2 && gen.items.filter((t) => t.includes('Elegir inversa')).length === 1 && gen.items.some((t) => /Arsenal vs Chelsea/.test(t) && t.includes('Est + Red Neu') && !t.includes('Elegir inversa')) && gen.items.some((t) => /Gana Alianza Lima.*→ Empate o Sporting Cristal/.test(t)),
    gen.items.join(' | '),
  );
  check(
    'selector por lado: el local acierta 90% (Liga 1, Est) y 80% (Premier, Red Neu)',
    lado.items.length === 2 && lado.items.every((t) => !t.includes('Elegir inversa')) && lado.items.some((t) => /Alianza Lima.*Est: .* · Local 90% de 10/.test(t)) && lado.items.some((t) => /Arsenal.*Red Neu: .* · Local 80% de 10/.test(t)),
    lado.items.join(' | '),
  );
  const selSaved = JSON.parse(repo.get(`docs/data/historial/${DAY}.json`).text).analyses.filter((a) => a.method.startsWith('selector'));
  check(
    'el selector se guarda con el análisis, cada sección aparte',
    selSaved.map((a) => a.method).sort().join() === 'selector,selector_lado' && selSaved.find((a) => a.method === 'selector').picks.filter((p) => p.inverse).every((p) => p.market === 'DC' && p.sel === 'X2' && p.orig.sel === 'home'),
    selSaved.map((a) => `${a.method}:${a.picks.length}`).join(', '),
  );
  check('sin desplazamiento horizontal (selector, celular)', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await page.screenshot({ path: path.join(OUT, '7b-celular-selector.png'), fullPage: true });

  // Prueba de precios: sin dinero, cada grupo aparte.
  check('la prueba de precios pregunta una vez por partido', asked.sort().join() === 'e1,e2,e4', asked.join(', '));
  await page.click('.tabs button[data-tab="analisis"]');
  await page.click('#tab-analisis button:has-text("Prueba: 3")');
  await page.waitForSelector('#tab-prueba .sel-sections');
  const groups = await page.$$eval('#tab-prueba .sel-sections .panel', (els) => els.map((e) => ({ title: e.querySelector('h3').textContent, items: [...e.querySelectorAll('.sel-item')].map((li) => li.textContent) })));
  check(
    'prueba: el grupo principal va de 1.35 a 2.00 y el aparte de 1.20 a 1.34',
    groups[0].title === 'Principal (1.35–2.00): 2 apuestas' && groups[1].title === 'Aparte (1.20–1.34): 1 apuesta' && groups[0].items.every((t) => /Más de 2.5 goles@ 1\.9\d? Betano · justa 1\.\d\d · \+\d\.\d% · 4 casas/.test(t)) && /Gana Alianza Lima@ 1.33 Betano/.test(groups[1].items[0]),
    JSON.stringify(groups),
  );
  const testNote = await page.textContent('#tab-prueba .summary');
  check('prueba: dice que es sin dinero y cuántos partidos comparó', testNote.includes('Sin dinero') && testNote.includes('2 de 3 partidos con cuotas de otras casas') && testNote.includes('Guardada en el seguimiento'), testNote.slice(-160));
  check('sin desplazamiento horizontal (prueba, celular)', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await page.screenshot({ path: path.join(OUT, '7d-celular-prueba.png'), fullPage: true });
  const beforeTotals = JSON.parse(repo.get('docs/data/historial/index.json').text).days[DAY];
  check('prueba: no suma en los totales del historial', beforeTotals.methods.precio?.n === 3 && beforeTotals.n === beforeTotals.methods.estadistico.n + beforeTotals.methods.red_neuronal.n, `${beforeTotals.n} · ${beforeTotals.methods.precio?.n}`);

  // Liquidación con los resultados publicados
  await page.click('.tabs button[data-tab="historial"]');
  await page.waitForSelector('#tab-historial .day');
  check('el historial muestra que guarda en GitHub', (await page.textContent('#tab-historial .banner')).includes('Guardando en GitHub'));

  // Random bets: antes de que empiecen los partidos (a la 1:00 de Lima), entre los picks de los dos análisis.
  await page.evaluate((t) => {
    window.realNow = Date.now.bind(Date);
    Date.now = () => t;
  }, Date.parse(`${DAY}T06:00:00Z`));
  await page.fill('.random-ctl input', '2');
  await page.click('.random-ctl button:has-text("Random bets")');
  await page.waitForSelector('.random-draw');
  const drawNote = await page.textContent('.random-draw p.note');
  const poolSize = Number(drawNote.match(/entre (\d+) picks?/)?.[1]);
  const drawn = await page.$$eval('.random-draw .leg-list li', (els) => els.map((e) => e.textContent.trim()));
  check('random bets: sortea el número de apuestas elegido', poolSize > 0 && drawn.length === Math.min(2, poolSize), `${drawn.length} de ${poolSize}: ${drawn.join(' | ')}`);
  check('random bets: entre los picks de los dos análisis', /análisis guardados \(estadístico y red neuronal\)/.test(drawNote), drawNote);
  await page.click('.random-draw button:has-text("Volver a sortear")');
  check('random bets: se puede volver a sortear', (await page.$$('.random-draw .leg-list li')).length === drawn.length);
  await page.click('.random-draw button:has-text("Guardar en el seguimiento")');
  await page.waitForFunction(() => /random bets guardadas|No se/.test(document.querySelector('#toast').textContent), null, { timeout: 20000 });
  const randomSaved = JSON.parse(repo.get(`docs/data/historial/${DAY}.json`).text).analyses.filter((a) => a.method === 'aleatorio');
  check(
    'random bets: se guardan en el seguimiento como un análisis más',
    randomSaved.length === 1 && randomSaved[0].picks.length === drawn.length && randomSaved[0].picks.every((p) => p.status === 'pending' && p.methods.length > 0) && !(await page.$('.random-draw')),
    `${await page.textContent('#toast')} · ${JSON.stringify(randomSaved.map((a) => a.picks.map((p) => p.label)))}`,
  );
  const methodLines = await page.locator('#tab-historial .day').first().locator('.day-line b').allTextContents();
  check('random bets: el día muestra su línea y su tabla', methodLines.join(',') === 'Red neuronal,Estadístico,Random' && (await page.$$eval('#tab-historial .panel h3', (els) => els.map((e) => e.textContent))).includes('Random bets'), methodLines.join(', '));
  check('sin desplazamiento horizontal (historial con random bets, celular)', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));

  // Apuestas demo (celular, sin extensión): cuotas publicadas de Apuesta Total y S/ 10 000 de saldo.
  await page.click('.tabs button[data-tab="apuestas"]');
  await page.waitForSelector('.sb-ev');
  check('apuestas demo: empieza con S/ 10 000', (await page.textContent('.sb-balance')).includes('10,000.00'), await page.textContent('.sb-balance'));
  const sbRows = await page.$$eval('.sb-ev .sb-teams', (els) => els.map((e) => e.textContent));
  check('apuestas demo: partidos por empezar con cuotas, por liga', sbRows.length === 3 && sbRows[0].includes('Arsenal'), sbRows.join(' | '));
  await page.locator('.sb-ev').nth(0).locator('.sb-odds .odd').first().click();
  await page.locator('.sb-ev').nth(1).locator('.sb-odds .odd').first().click();
  check('apuestas demo: con dos partidos el boleto pasa a combinada', /2\s*Combinada/.test(await page.textContent('.sb-slipbar')), await page.textContent('.sb-slipbar'));
  await page.click('.sb-slipbar');
  await page.fill('.sb-slip .sb-stake input', '100');
  await placeBet(page);
  let demo = JSON.parse(repo.get('docs/data/apuestas/demo.json')?.text || '{}');
  check(
    'apuestas demo: la combinada se guarda en GitHub y descuenta el saldo',
    demo.bets?.length === 1 && demo.bets[0].kind === 'combinada' && demo.bets[0].stake === 100 && demo.bets[0].legs.length === 2 && (await page.textContent('.sb-balance')).includes('9,900.00'),
    `${await page.textContent('#toast')} · ${JSON.stringify(demo.bets?.map((b) => [b.kind, b.stake, b.legs.length]))}`,
  );
  await page.locator('.sb-more').nth(2).click();
  await page.waitForSelector('.sb-mkt');
  const sbMarkets = await page.$$eval('.sb-mkt-h span:first-child', (els) => els.map((e) => e.textContent));
  check('apuestas demo: el partido muestra todos sus mercados', ['Resultado final', 'Doble oportunidad', 'Total de goles'].every((m) => sbMarkets.includes(m)), sbMarkets.join(' | '));
  await page.click('.sb-mkt:has-text("Total de goles") .odd:has-text("Más de 2.5")');
  await page.click('.sb-slipbar');
  await page.fill('.sb-slip .sb-stake input', '50');
  await placeBet(page);
  demo = JSON.parse(repo.get('docs/data/apuestas/demo.json').text);
  check('apuestas demo: una simple a más de 2.5 goles', demo.bets.length === 2 && demo.bets[1]?.kind === 'simple' && demo.bets[1]?.legs[0].market === 'OU' && demo.bets[1]?.legs[0].line === 2.5 && (await page.textContent('.sb-balance')).includes('9,850.00'), JSON.stringify(demo.bets[1]?.legs?.[0]).slice(0, 160));
  check('sin desplazamiento horizontal (apuestas, celular)', !(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1)));
  await page.screenshot({ path: path.join(OUT, '9-celular-apuestas.png'), fullPage: false });
  await page.click('.tabs button[data-tab="historial"]');
  await page.evaluate(() => (Date.now = window.realNow));

  await page.evaluate(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + 36 * 3600000;
  });
  await page.click('#tab-historial >> text=Actualizar resultados');
  await page.waitForFunction(() => /Resultados:|No hay partidos|No se pudieron/.test(document.querySelector('#toast').textContent), null, { timeout: 30000 });
  const toast = await page.textContent('#toast');
  check('liquida con los resultados publicados', /Resultados: [1-9]\d* apuestas liquidadas/.test(toast), toast);
  await page.waitForTimeout(500);
  await page.click('#tab-historial .day-head');
  await page.waitForSelector('#tab-historial .day-body .fold');
  const folds = await page.$$eval('#tab-historial .day-body .fold', (els) => els.map((e) => [e.open, e.querySelector('summary').textContent.trim()]));
  check('el detalle del día agrupa los picks por nivel, plegados', folds.length > 0 && folds.every(([open, t]) => !open && /^(Alta|Moderada-alta|Moderada|Combinadas|Otros)/.test(t)), folds.map(([, t]) => t).join(' | '));
  await page.click('#tab-historial .day-body .fold summary');
  check('un nivel se despliega al tocarlo', await page.isVisible('#tab-historial .day-body .fold[open] .status-pill'));
  const subs = await page.$$eval('#tab-historial .day-body .fold[open] .league-sub', (els) => els.map((e) => e.textContent.trim()));
  check('dentro de cada nivel, los picks van por liga', subs.length > 0 && subs.every((t) => /^\S+ .+ · \d+$/.test(t)), subs.join(' | '));
  await page.click('#tab-historial .day-body .fold[open] summary');
  check('y se vuelve a plegar', !(await page.$('#tab-historial .day-body .fold[open]')));
  const pills = await page.$$eval('#tab-historial .day-body .status-pill', (els) => els.map((e) => e.textContent));
  check('sin apuestas pendientes tras liquidar', pills.length > 0 && !pills.includes('Pendiente'), pills.join(', '));
  const bigFiles = [...repo.entries()].filter(([, f]) => f.text.length > BIG_FILE).map(([p]) => p);
  const trainRows = JSON.parse(repo.get(`docs/data/entrenamiento/${DAY.slice(0, 7)}.json`).text).rows;
  check('los archivos grandes se leen completos (sin perder filas)', bigFiles.length > 0 && trainRows.length > 0 && trainRows.some((r) => r.y != null), `${bigFiles.join(', ')} · ${trainRows.length} filas`);
  check('los resultados quedan en GitHub', JSON.parse(repo.get(`docs/data/historial/${DAY}.json`).text).analyses.every((a) => a.picks.every((p) => p.status !== 'pending')));
  const index = JSON.parse(repo.get('docs/data/historial/index.json').text).days[DAY];
  check('el resumen guarda los resultados de cada método', index.methods.estadistico.won + index.methods.estadistico.lost > 0 && index.methods.red_neuronal.won + index.methods.red_neuronal.lost > 0, JSON.stringify(index.methods).slice(0, 160));
  demo = JSON.parse(repo.get('docs/data/apuestas/demo.json').text);
  const [combo, single] = demo.bets;
  check(
    'apuestas demo: se liquidan con "Actualizar resultados" y pagan',
    combo.status === 'won' && Math.abs(combo.payout - Math.round(100 * combo.legs[0].price * combo.legs[1].price * 100) / 100) < 0.011 && single.status === 'lost' && single.payout === 0 && /2 apuestas demo liquidadas/.test(toast),
    `${toast} · ${JSON.stringify(demo.bets.map((b) => [b.kind, b.status, b.payout]))}`,
  );
  check('el selector se liquida con los demás', index.methods.selector?.pending === 0 && index.methods.selector.won + index.methods.selector.lost > 0 && index.methods.selector_lado?.pending === 0, JSON.stringify(index.methods.selector?.byKind));
  const price = index.methods.precio;
  check(
    'prueba: se liquida con los demás y guarda la cuota de cierre',
    price?.pending === 0 && price.byLevel.principal.won === 1 && price.byLevel.principal.lost === 1 && price.byLevel.aparte.won === 1 && price.price.noClose === 0 && price.price.groups.principal.closed === 2,
    JSON.stringify(price?.price),
  );
  await page.click('.tabs button[data-tab="prueba"]');
  const track = await page.$$eval('#tab-prueba .price-track', (els) => els.map((e) => e.textContent));
  check('prueba: el seguimiento compara lo que acertó con lo que necesitaba', track.length === 2 && /Acertó50\.0%Necesitaba acertar5\d\.\d%/.test(track[0]) && /Ventaja al cierre\+\d\.\d%/.test(track[0]) && /Muy pocas apuestas/.test(track[0]), track[0]);
  await page.click('#tab-prueba .day-head');
  await page.waitForSelector('#tab-prueba .day-body .fold');
  await page.click('#tab-prueba .day-body .fold summary');
  check('prueba: el día se abre por grupo, con la ventaja al cierre de cada apuesta', /cierre \+\d/.test(await page.textContent('#tab-prueba .day-body .fold[open]')));
  await page.screenshot({ path: path.join(OUT, '7e-celular-prueba-seguimiento.png'), fullPage: true });
  await page.click('.tabs button[data-tab="selector"]');
  await page.click('#tab-selector .day-head');
  await page.waitForSelector('#tab-selector .day-body .fold');
  const selDay = await page.$$eval('#tab-selector .day-body .fold summary', (els) => els.map((e) => e.textContent.trim()));
  check('el seguimiento del selector va por día, con directas e inversas', selDay.some((t) => t.startsWith('Directas')) && selDay.some((t) => t.startsWith('Elegir inversa')), selDay.join(' | '));
  const selTotals = await page.$$eval('#tab-selector .grid2 .panel h3', (els) => els.map((e) => e.textContent));
  check('totales del selector por sección', selTotals.join() === 'Selector general,Selector por lado', selTotals.join(', '));
  await page.screenshot({ path: path.join(OUT, '7c-celular-selector-seguimiento.png'), fullPage: true });
  await page.click('.tabs button[data-tab="historial"]');
  check('random bets: se liquidan con los demás y se siguen aparte', index.methods.aleatorio?.n === drawn.length && index.methods.aleatorio.pending === 0 && index.n === index.methods.estadistico.n + index.methods.red_neuronal.n, JSON.stringify(index.methods.aleatorio));

  // Resumen pisado con una copia vieja (resultados como pendientes): "Actualizar resultados" lo repara.
  const idxFile = repo.get('docs/data/historial/index.json');
  const good = JSON.parse(idxFile.text);
  const bad = structuredClone(good);
  Object.assign(bad.days[DAY].methods.estadistico, { won: 0, lost: 0, pending: good.days[DAY].methods.estadistico.n });
  bad.days[DAY].pendingAll = good.days[DAY].methods.estadistico.n;
  repo.set('docs/data/historial/index.json', { text: JSON.stringify(bad), sha: `${idxFile.sha}-viejo` });
  await page.evaluate(() => (document.querySelector('#toast').textContent = ''));
  await page.click('#tab-historial >> text=Actualizar resultados');
  await toastIs(page, /Resultados:|No hay partidos|No se pudieron/);
  const healed = JSON.parse(repo.get('docs/data/historial/index.json').text).days[DAY].methods.estadistico;
  check('un resumen pisado se repara al actualizar resultados', healed.won === good.days[DAY].methods.estadistico.won && healed.pending === 0, JSON.stringify(healed).slice(0, 120));
  await page.click('#tab-historial [aria-label="Análisis a mostrar en cada día"] button:has-text("Red neuronal")');
  check('el detalle del día se filtra por método', (await page.$$('#tab-historial .day-body .method-tag.estadistico')).length === 0 && (await page.$$('#tab-historial .day-body .method-tag.red_neuronal')).length === 1);
  // Aciertos del día por nivel de confianza: en la cabecera y en la tabla del día abierto.
  const levelChips = await page.$$eval('#tab-historial .day-line .chip.lvl', (els) => els.map((e) => e.textContent.trim()));
  check('cada día cuenta los aciertos por nivel', levelChips.length > 0 && levelChips.every((t) => /^(Alta|Mod-alta|Moderada|Combinadas) \d+\/\d+/.test(t)), levelChips.join(' | '));
  // "29/41 · 71%": el porcentaje de acertadas coincide con la cuenta (sin resueltas, sin porcentaje).
  const hitChips = await page.$$eval('#tab-historial .day-line .chip', (els) => els.map((e) => e.textContent.trim()).filter((t) => /\d+\/\d+/.test(t)));
  const pctMatches = (t) => {
    const [, won, resolved] = t.match(/(\d+)\/(\d+)/).map(Number);
    const shown = t.match(/· (\d+)%/);
    return resolved ? Boolean(shown) && Number(shown[1]) === Math.round((won / resolved) * 100) : !shown;
  };
  check('muestra el porcentaje de acertadas del día y de cada nivel', hitChips.some((t) => / aciertos · \d+%$/.test(t)) && hitChips.every(pctMatches), hitChips.join(' | '));
  const dayTable = await page.textContent('#tab-historial .day-body .day-table');
  check('el día abierto muestra la tabla por nivel', /Red neuronal: aciertos del día por nivel/.test(dayTable) && /Total picks/.test(dayTable), dayTable.replace(/\s+/g, ' ').slice(0, 160));
  await page.screenshot({ path: path.join(OUT, '8-celular-historial.png'), fullPage: false });
  await page.click('.tabs button[data-tab="partidos"]');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  check('sin desplazamiento horizontal (automático, celular)', !overflow);
  await context.close();
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const server = spawn('python3', ['-m', 'http.server', String(PORT), '--directory', path.join(ROOT, 'docs')], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 800));
  const browser = await chromium.launch(process.env.E2E_CHROME ? { channel: process.env.E2E_CHROME } : {});
  const errors = [];
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'es-PE', timezoneId: 'America/Lima' });
    await context.addInitScript(MOCK);
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: URL });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && !m.text().includes('404') && errors.push(m.text())); // 404: datos publicados que no existen en la prueba

    // 1) Partidos
    await page.goto(URL);
    await page.waitForSelector('.league');
    check('detecta la extensión', (await page.getAttribute('#ext-status .chip:has-text("Extensión")', 'title')).includes('9.9.9'));
    check('con la extensión empieza con Sofascore', (await page.textContent('.segmented button.active')) === 'Sofascore');
    const leagues = await page.$$eval('.league .name', (els) => els.map((e) => e.textContent));
    check('muestra las ligas de fútbol ordenadas por importancia', leagues.join(',') === 'Premier League,Serie A,Liga 1', leagues.join(', '));
    await page.click('.league:has-text("Liga 1") .league-title');
    await page.waitForSelector('.league:has-text("Liga 1") .match');
    const homes = await page.$$eval('.league:has-text("Liga 1") .match .teams span:first-child', (els) => els.map((e) => e.textContent));
    check('partidos de cada liga en orden alfabético (A–Z)', homes.length > 2 && homes.join() === [...homes].sort((a, b) => a.localeCompare(b, 'es')).join(), homes.join(' | '));
    await page.click('#tab-partidos .segmented button:has-text("Hora")');
    const times = await page.$$eval('.league:has-text("Liga 1") .match .time', (els) => els.map((e) => e.textContent));
    check('con "Hora", partidos de cada liga ordenados por hora', times.length > 2 && times.join() === [...times].sort().join(), times.join(' '));
    await page.click('#tab-partidos .segmented button:has-text("A–Z")');
    // Fijar una liga: sube primera, sigue fijada al recargar y se puede quitar.
    check('los partidos no tienen pin', (await page.$$('.match .pin')).length === 0);
    await page.click('.league:has-text("Liga 1") .league-head .pin');
    const order = async () => page.$$eval('.league .name', (els) => els.map((e) => e.textContent));
    check('una liga fijada sube primera', (await order())[0] === 'Liga 1' && Boolean(await page.$('.league.pinned:has-text("Liga 1")')), (await order()).join(', '));
    await page.reload();
    await page.waitForSelector('.league');
    check('las ligas fijadas se mantienen al recargar', (await order())[0] === 'Liga 1');
    await page.click('.league.pinned .pin');
    check('se puede quitar una liga fijada', !(await page.$('.league.pinned')) && (await order())[0] === 'Premier League', (await order()).join(', '));
    await page.click('.league:has-text("Premier League") .league-head input');
    await page.click('.league:has-text("Liga 1") .league-head input');
    await page.click('.sport:has-text("Básquet")');
    await page.waitForSelector('.league:has-text("NBA")');
    await page.click('.league:has-text("NBA") .league-head input');
    await page.click('.sport:has-text("Tenis")');
    await page.waitForSelector('.league:has-text("ATP Tokyo")');
    await page.click('.league:has-text("ATP Tokyo") .league-head input');
    await page.click('.sport:has-text("Fútbol")');
    await page.waitForSelector('.match');
    const count = await page.textContent('#sel-count');
    check('marca ligas completas de varios deportes', count.startsWith('11 '), count);
    check('no deja marcar partidos ya empezados', await page.$eval('.league:has-text("Serie A") .league-head input', (el) => el.disabled));
    await page.screenshot({ path: path.join(OUT, '1-partidos.png'), fullPage: true });

    // 2) Análisis estadístico
    await page.click('#run-stats');
    await page.waitForSelector('#tab-analisis .summary h2', { timeout: 60000 });
    await page.waitForSelector('.chip:has-text("Guardado en el historial")', { timeout: 30000 });
    const summary = await page.textContent('#tab-analisis .summary');
    check('analiza los 11 partidos', summary.includes('11 partidos analizados'), summary.slice(0, 120));
    check('Apuesta Total emparejada', /Apuesta Total · \d+ partidos/.test(summary), summary.match(/Apuesta Total[^A-Z]*/)?.[0]);
    check('Betano emparejada aunque falle en otros deportes', /Betano · \d+ partidos/.test(summary), summary.match(/Betano[^A-Z]*/)?.[0]);
    const log = await page.evaluate(() => window.__BDP_MOCK_LOG__);
    check('abre la página de cada partido de Betano (todos los mercados)', log.includes('betano.getEventMarkets'));
    check('suma las estadísticas de equipo de Flashscore a los partidos de Sofascore', log.includes('flashscore.getTeamFeeds') && /Flashscore · \d+ partidos/.test(summary), summary.match(/Flashscore[^A-Z]*/)?.[0]);
    // Filas de entrenamiento guardadas en el navegador: incluyen los mercados nuevos.
    const rowMarkets = await page.evaluate(async () => {
      const st = await import(new URL('js/storage.js', location.href).href);
      const out = new Set();
      for (const p of await st.localPaths()) if (p.includes('entrenamiento')) for (const r of (await st.read(p))?.rows || []) out.add(r.market);
      return [...out];
    });
    check('analiza los mercados nuevos (córners, 1.er tiempo, descanso/final)', ['OU.corners', '1X2@h1', 'OU.cards'].every((m) => rowMarkets.includes(m)), rowMarkets.join(' '));
    const levels = await page.$$eval('#tab-analisis .card', (cards) => cards.map((c) => c.className));
    check(
      'hay picks por nivel y combinadas',
      levels.some((c) => c.includes('alta')) && levels.some((c) => c.includes('combo')),
      `${levels.length} tarjetas`,
    );
    const comboText = await page.$$eval('.card.combo .odds', (els) => els.map((e) => Number(e.textContent)));
    check('las combinadas alcanzan la cuota objetivo', comboText.length > 0 && comboText.every((o) => o >= 5), comboText.join(', '));
    await page.screenshot({ path: path.join(OUT, '2-analisis.png'), fullPage: true });
    await page.click('text=Copiar picks');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    check('copia los picks como texto', copied.includes('Confianza') && copied.includes('@'), copied.split('\n').slice(0, 3).join(' | '));

    // 3) Historial
    await page.click('.tabs button[data-tab="historial"]');
    await page.waitForSelector('#tab-historial .day');
    check('el historial guarda el día con picks pendientes', (await page.textContent('#tab-historial .day')).includes('pendientes'));
    check('avisa que se guarda solo en el navegador', (await page.textContent('#tab-historial .banner')).includes('solo en este navegador'));

    // 4) Actualizar resultados (se adelanta el reloj para que los partidos hayan terminado)
    await page.evaluate(() => {
      const real = Date.now.bind(Date);
      Date.now = () => real() + 36 * 3600000;
    });
    await page.click('#tab-historial >> text=Actualizar resultados');
    await page.waitForFunction(() => /Resultados:|No hay partidos|No se pudieron/.test(document.querySelector('#toast').textContent), null, { timeout: 60000 });
    const toast = await page.textContent('#toast');
    check('liquida las apuestas con los resultados', /Resultados: \d+ apuestas liquidadas/.test(toast), toast);
    await page.waitForTimeout(500);
    await page.click('#tab-historial .day-head');
    await page.waitForSelector('#tab-historial .day-body .status-pill.won, .day-body .status-pill.lost', { state: 'attached' });
    const pills = await page.$$eval('#tab-historial .day-body .status-pill', (els) => els.map((e) => e.textContent));
    check('marca ganadas y perdidas', pills.includes('Ganada') && pills.includes('Perdida') && !pills.includes('Pendiente'), `${pills.length} apuestas`);
    const table = await page.textContent('.panel table');
    check('calcula aciertos y ganancia por nivel', /%/.test(table), table.replace(/\s+/g, ' ').slice(0, 160));
    const netPanel = await page.textContent('.panel:has(h3:text-is("Entrenamiento de la red neuronal"))');
    check('la red neuronal registra los resultados para aprender', /Faltan resultados con la fórmula nueva del análisis estadístico: [1-9]\d* de 3000/.test(netPanel), netPanel.replace(/\s+/g, ' ').slice(0, 200));
    await page.screenshot({ path: path.join(OUT, '3-historial.png'), fullPage: true });

    // 5) Análisis con red neuronal (tras analizar, los partidos quedan desmarcados)
    check('tras el análisis los partidos quedan desmarcados', (await page.textContent('#sel-count')).startsWith('0 ') && (await page.$eval('#run-nn', (b) => b.disabled)));
    await page.click('.tabs button[data-tab="partidos"]');
    await page.waitForSelector('.league:has-text("Premier League")');
    await page.click('.league:has-text("Premier League") .league-head input');
    await page.click('#run-nn');
    await page.waitForSelector('#tab-analisis .summary h2:has-text("red neuronal")', { timeout: 60000 });
    const nnBanner = await page.textContent('#tab-analisis .summary .banner');
    check('el análisis con red neuronal explica su estado', /[1-9]\d* de 3000/.test(nnBanner), nnBanner.slice(0, 160));
    const nnSummary = await page.textContent('#tab-analisis .summary');
    check('la red neuronal usa noticias de Flashscore, ESPN y FotMob', /Noticias · \d+ noticias/.test(nnSummary), nnSummary.match(/Noticias[^A-Z]*/)?.[0]);
    const compare = await page.textContent('#tab-analisis .compare');
    check('compara el análisis estadístico con el de red neuronal', compare.includes('Estadístico') && compare.includes('Red neuronal') && /por separado/.test(compare), compare.replace(/\s+/g, ' ').slice(0, 200));
    await page.click('#tab-analisis .segmented button:has-text("Estadístico")');
    check('se puede volver a ver el análisis estadístico', (await page.textContent('#tab-analisis .summary h2')) === 'Análisis estadístico');
    await page.screenshot({ path: path.join(OUT, '3b-comparacion.png'), fullPage: false });
    await page.click('.tabs button[data-tab="historial"]');
    await page.waitForSelector('#tab-historial .day-line');
    const lines = await page.$$eval('#tab-historial .day-line b', (els) => els.map((e) => e.textContent));
    check('el historial sigue cada método por separado (primero la red neuronal)', lines.join(',') === 'Red neuronal,Estadístico', lines.join(', '));
    await page.waitForSelector('#tab-historial .day-body .method-tag'); // el día quedó abierto desde el paso 4
    await page.screenshot({ path: path.join(OUT, '3c-historial-metodos.png'), fullPage: true });
    const panels = await page.$$eval('#tab-historial .panel h3', (els) => els.map((e) => e.textContent));
    check('resultados por nivel de cada método', panels.includes('Análisis estadístico') && panels.includes('Análisis con red neuronal'), panels.join(', '));
    const dayFilter = '#tab-historial [aria-label="Análisis a mostrar en cada día"]';
    await page.click(`${dayFilter} button:has-text("Por deporte")`);
    const sportTab = await page.textContent('#tab-historial .sport-view');
    check('"Por deporte" cuenta desde el 2 de diciembre', /Desde el 2 de diciembre/.test(sportTab));
    check('pestaña "Por deporte": cada deporte con sus mercados', /Fútbol/.test(sportTab) && (await page.$$('#tab-historial .sport-view tr.sub')).length > 0 && /%/.test(sportTab) && !(await page.$('#tab-historial .day')), sportTab.replace(/\s+/g, ' ').slice(0, 160));
    await page.click('#tab-historial .sport-view .segmented button:has-text("Red neuronal")');
    check('la pestaña "Por deporte" cambia de método', (await page.textContent('#tab-historial .sport-view .segmented button.active')) === 'Red neuronal');
    await page.click('#tab-historial .sport-view [aria-label="Desglose de cada deporte"] button:has-text("Ligas y mercados")');
    const leagueRows = await page.$$eval('#tab-historial .sport-view tr.league-row td:first-child', (els) => els.map((e) => e.textContent));
    check('la pestaña "Por deporte" desglosa cada deporte por liga', leagueRows.length > 0 && leagueRows.some((t) => /Premier League|Liga 1|NBA|ATP/.test(t)) && !(await page.$('#tab-historial .sport-view tr.sub2')), leagueRows.join(' | '));
    await page.click('#tab-historial .sport-view tr.league-row');
    const leagueMarkets = await page.$$eval('#tab-historial .sport-view tr.sub2 td:first-child', (els) => els.map((e) => e.textContent));
    check('cada liga se despliega con sus mercados', leagueMarkets.length > 0, leagueMarkets.join(' | '));
    await page.click('#tab-historial .sport-view tr.league-row');
    check('y se vuelve a plegar', !(await page.$('#tab-historial .sport-view tr.sub2')));
    await page.click('#tab-historial .sport-view [aria-label="Desglose de cada deporte"] button:has-text("Ligas y lados")');
    await page.click('#tab-historial .sport-view tr.league-row');
    const sideRows = await page.$$eval('#tab-historial .sport-view tr.sub3 td:first-child', (els) => els.map((e) => e.textContent));
    check('"Ligas y lados": cada mercado de la liga con sus lados', sideRows.length > 0 && sideRows.every((t) => /^(Más|Menos|Local|Empate|Visitante|1X|X2|12|Sí|No|Impar|Par|Ninguno|Exacto|Otros)/.test(t)), sideRows.join(' | '));
    await page.screenshot({ path: path.join(OUT, '3d-ligas-y-lados.png'), fullPage: false });
    await page.click('#tab-historial .sport-view tr.league-row');
    await page.click('#tab-historial .sport-view [aria-label="Desglose de cada deporte"] button:has-text("Mercados")');
    await page.click(`${dayFilter} button:has-text("Ambos")`);
    const tableOverflow = await page.evaluate(() => [...document.querySelectorAll('.panel')].some((p) => p.scrollWidth > p.clientWidth + 1));
    check('las tablas del historial caben en su panel', !tableOverflow);

    // 5b) Apuestas demo con la extensión: cuotas de Betano y todos sus mercados.
    const bday = await betanoDay();
    await context.route('**/data/fuente/**', (route) => {
      const rel = new globalThis.URL(route.request().url()).pathname.split('/data/fuente/')[1];
      return bday.files[rel] ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(bday.files[rel]) }) : route.fulfill({ status: 404, body: '' });
    });
    await page.evaluate((t) => {
      window.realNow = Date.now.bind(Date);
      Date.now = () => t;
    }, Date.parse(`${bday.DAY}T06:00:00Z`));
    await page.click('.tabs button[data-tab="apuestas"]');
    await page.waitForSelector('.sb-ev');
    await page.waitForFunction(() => /Cuotas de Betano en 1 partidos/.test(document.querySelector('.sb-src')?.textContent || ''), null, { timeout: 20000 }).catch(() => {});
    check('apuestas demo: con la extensión usa las cuotas de Betano', /Cuotas de Betano en 1 partidos/.test(await page.textContent('.sb-src')), await page.textContent('.sb-src'));
    await page.click('.sb-more');
    await page.waitForFunction(() => /todos los mercados\)/.test(document.querySelector('.sb-evhead')?.textContent || ''), null, { timeout: 20000 }).catch(() => {});
    const bTabs = await page.$$eval('.sb-tabs button', (els) => els.map((e) => e.textContent));
    check('apuestas demo: todos los mercados de Betano, por pestañas', ['Principales', 'Mitades', 'Córners', 'Tarjetas'].every((t) => bTabs.includes(t)) && /todos los mercados\)/.test(await page.textContent('.sb-evhead')), bTabs.join(' | '));
    await page.click('.sb-tabs button:has-text("Córners")');
    await page.locator('.sb-mkt .odd').first().click();
    await page.fill('.sb-slip .sb-stake input', '25');
    await placeBet(page);
    const localDemo = await page.evaluate(async () => (await import(new URL('js/storage.js', location.href).href)).read('data/apuestas/demo.json'));
    const bLeg = localDemo?.bets?.[0]?.legs?.[0];
    check('apuestas demo: sin token se guardan en el navegador (córners de Betano)', localDemo?.bets?.length === 1 && bLeg.source === 'betano' && String(bLeg.market).startsWith('OU.corners') && localDemo.bets[0].stake === 25, JSON.stringify(bLeg).slice(0, 180));
    await page.screenshot({ path: path.join(OUT, '5b-apuestas-betano.png'), fullPage: false });
    await page.evaluate(() => (Date.now = window.realNow));
    await page.click('.tabs button[data-tab="historial"]');

    // 6) Celular
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(OUT, '4-celular-analisis.png'), fullPage: false });
    await page.click('.tabs button[data-tab="partidos"]');
    await page.screenshot({ path: path.join(OUT, '5-celular-partidos.png'), fullPage: false });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
    check('sin desplazamiento horizontal en celular', !overflow);

    // 7) Sin extensión (celular): datos automáticos y token de GitHub en el navegador
    await withoutExtension(browser, errors);
  } finally {
    check('sin errores de JavaScript', errors.length === 0, errors.slice(0, 3).join(' | '));
    await browser.close();
    server.kill();
  }
  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} comprobaciones correctas. Capturas en ${OUT}`);
  process.exitCode = failed.length ? 1 : 0;
})();
