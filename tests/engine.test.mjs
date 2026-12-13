import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeEvent, blend } from '../docs/js/analysis/engine.js';
import { FEATURES } from '../docs/js/analysis/features.js';
import { familyOf, parseMarketId } from '../docs/js/analysis/catalog.js';
import { offersFromApuestaTotal, offersFromBetano, offersFromSofascore } from '../docs/js/analysis/markets.js';
import { Corrector } from '../docs/js/analysis/neural.js';
import { buildCombos, DEFAULT_SETTINGS, selectPicks } from '../docs/js/analysis/picks.js';
import { compactAnalysis, daySummary, trainingRows } from '../docs/js/history.js';

const last = (pairs, start = Date.parse('2026-09-28T12:00:00Z')) =>
  pairs.map(([gf, ga], i) => ({ start: start - i * 7 * 864e5, home: i % 2 === 0, gf, ga, r: gf > ga ? 'W' : gf < ga ? 'L' : 'D' }));

const ev = {
  id: 101,
  sport: 'football',
  start: Date.parse('2026-10-02T18:45:00Z'),
  tournament: { id: 10783, name: 'UEFA Nations League' },
  category: { name: 'Europe' },
  home: { id: 1, name: 'Belgium', short: 'Belgium' },
  away: { id: 2, name: 'Türkiye', short: 'Türkiye' },
  state: 'pendiente',
};

const details = {
  lastHome: last([[3, 1], [2, 0], [1, 1], [4, 0], [2, 1], [0, 1], [3, 0], [2, 2], [1, 0], [2, 0]]),
  lastAway: last([[1, 1], [0, 2], [2, 1], [1, 3], [0, 0], [1, 2], [2, 2], [0, 1], [1, 1], [3, 2]]),
  h2h: { homeWins: 3, draws: 1, awayWins: 1 },
  missing: { home: [], away: [{ player: 'X' }, { player: 'Y' }] },
  votes: { home: 0.68, draw: 0.17, away: 0.15 },
  odds: [
    { name: 'Full time', group: null, choices: [{ name: '1', price: 1.5 }, { name: 'X', price: 4.4 }, { name: '2', price: 6 }] },
    { name: 'Match goals', group: '2.5', choices: [{ name: 'Over', price: 1.45 }, { name: 'Under', price: 2.7 }] },
  ],
};

const atMarkets = [
  { name: 'Resultado del partido (1X2)', type: 'ML0', selections: [{ name: 'Empate', price: 4.55 }, { name: 'Bélgica', price: 1.52 }, { name: 'Turquía', price: 5.3 }] },
  { name: 'Total de goles', type: 'OU200', selections: [{ name: 'Más de 1.5', price: 1.13 }, { name: 'Menos de 1.5', price: 5.9 }, { name: 'Más de 2.5', price: 1.43 }, { name: 'Menos de 2.5', price: 2.79 }] },
  { name: 'Ambos equipos anotan', type: 'QA158', selections: [{ name: 'Sí', price: 1.56 }, { name: 'No', price: 2.37 }] },
  { name: 'Doble Oportunidad', type: 'QA61', selections: [{ name: 'Bélgica o Empate', price: 1.17 }, { name: 'Empate o Turquía', price: 2.47 }, { name: 'Bélgica o Turquía', price: 1.21 }] },
];

function offers() {
  return [...offersFromSofascore(details.odds, ev), ...offersFromApuestaTotal(atMarkets, { home: 'Bélgica', away: 'Turquía' }, ev)];
}

test('la probabilidad base queda entre el modelo y el mercado', () => {
  const p = blend(0.8, 0.6, 1, 'goals');
  assert.ok(p > 0.6 && p < 0.8);
  assert.equal(blend(null, 0.6, 1, 'goals'), 0.6);
});

test('analiza un partido con estadísticas y cuotas de dos casas', () => {
  const { model, candidates } = analyzeEvent(ev, details, offers(), {});
  assert.ok(model, 'debe haber modelo con 10 partidos por equipo');
  const keys = candidates.map((c) => c.key);
  for (const k of ['1X2|home|', '1X2|draw|', '1X2|away|', 'DC|1X|', 'OU|over|2.5', 'BTTS|yes|']) assert.ok(keys.includes(k), `falta ${k}`);
  const home = candidates.find((c) => c.key === '1X2|home|');
  assert.equal(home.best.source, 'apuestatotal');
  assert.equal(home.best.price, 1.52);
  assert.equal(home.prices.sofascore, 1.5);
  assert.ok(home.pMarket > 0.6 && home.pMarket < 0.67);
  assert.equal(home.label, 'Gana Belgium');
  for (const c of candidates) {
    assert.equal(c.x.length, FEATURES.length);
    assert.ok(c.x.every(Number.isFinite));
    assert.ok(c.p > 0 && c.p < 1);
    assert.equal(c.p, c.pBase, 'el análisis estadístico usa la probabilidad base');
  }
  // OU 0.5 está en el modelo pero ninguna casa lo ofrece: no se incluye.
  assert.ok(!keys.includes('OU|over|0.5'));
});

test('la red sin entrenar da lo mismo que el análisis estadístico', () => {
  const net = new Corrector({ inputs: FEATURES.length });
  const est = analyzeEvent(ev, details, offers(), {}).candidates;
  const rn = analyzeEvent(ev, details, offers(), { network: net, method: 'red_neuronal' }).candidates;
  assert.deepEqual(
    rn.map((c) => c.p),
    est.map((c) => c.p),
  );
});

test('del análisis al historial: picks, combinadas, filas de entrenamiento y resumen', () => {
  const { candidates } = analyzeEvent(ev, details, offers(), {});
  const second = { ...ev, id: 102, home: { id: 3, name: 'France' }, away: { id: 4, name: 'Italy' } };
  const at2 = [{ name: 'Doble Oportunidad', type: 'QA61', selections: [{ name: 'Francia o Empate', price: 1.2 }, { name: 'Empate o Italia', price: 2.82 }, { name: 'Francia o Italia', price: 1.18 }] }];
  const more = analyzeEvent(second, details, offersFromApuestaTotal(at2, { home: 'Francia', away: 'Italia' }, second), {}).candidates;
  const all = [...candidates, ...more];
  const result = {
    id: 'est-1',
    method: 'estadistico',
    created: new Date().toISOString(),
    date: '2026-10-02',
    settings: DEFAULT_SETTINGS,
    network: null,
    sources: {},
    events: { 101: { home: 'Belgium', away: 'Türkiye' }, 102: { home: 'France', away: 'Italy' } },
    candidates: all,
    picks: selectPicks(all),
    combos: buildCombos(all, { ...DEFAULT_SETTINGS, comboTargets: [1.3] }),
  };
  assert.ok(result.picks.length > 0);
  const stored = compactAnalysis(result);
  assert.equal(stored.picks.length, result.picks.length);
  assert.ok(stored.picks.every((p) => p.status === 'pending' && p.match && p.odds > 1));
  for (const k of stored.combos) assert.ok(k.legs.every((l) => l.market && l.match));
  const rows = trainingRows(result);
  // Selecciones informativas sin censura extrema (25 % a 97 %).
  assert.equal(rows.length, all.filter((c) => c.pBase >= 0.25 && c.pBase <= 0.97).length);
  assert.ok(rows.length > 0);
  assert.ok(rows.every((r) => r.y === null && r.x.length === FEATURES.length));
  const s = daySummary({ analyses: [stored] });
  assert.equal(s.n, stored.picks.length);
  assert.equal(s.pending, stored.picks.length);
});

test('amortiguación bayesiana de Cauchy evita sobreconfianza extrema frente a cuotas 50/50', async () => {
  const { blend } = await import('../docs/js/analysis/engine.js');
  // Si el modelo alucina 99 % pero el mercado paga ~50 %, no puede producir 90 %+.
  const p = blend(0.99, 0.5, 0.85, 'points');
  assert.ok(p > 0.5 && p < 0.65, `blend demasiado confiado: ${p}`);
});

// Mercados de Betano que no tienen modelo propio: se simulan con lo esperado
// ya calibrado con las cuotas principales.
const betano = [
  { name: 'Resultado Final', selections: [{ name: '1', price: 1.52 }, { name: 'X', price: 4.4 }, { name: '2', price: 5.8 }] },
  { name: 'Total de goles Más/Menos', selections: [{ name: 'Más de 2.5', price: 1.45 }, { name: 'Menos de 2.5', price: 2.7 }] },
  { name: 'Primer Tiempo - Resultado', selections: [{ name: '1', price: 2.05 }, { name: 'X', price: 2.25 }, { name: '2', price: 6.5 }] },
  { name: 'Descanso/Final', selections: [{ name: '1/1', price: 2.4 }, { name: 'X/1', price: 4.6 }, { name: '2/2', price: 11 }] },
  { name: 'Total de Córners', selections: [{ name: 'Más de 9.5', price: 1.85 }, { name: 'Menos de 9.5', price: 1.9 }] },
  { name: 'Resultado Exacto', selections: [{ name: '2-0', price: 7 }, { name: '1-0', price: 8.5 }] },
];
const teamStats = {
  home: { corners: { for: 6.1, against: 3.8, n: 8 } },
  away: { corners: { for: 4.2, against: 5.3, n: 8 } },
};

test('mercados nuevos: simulados, coherentes con el mercado principal y con etiqueta', () => {
  const offers = offersFromBetano(betano, { home: 'Belgium', away: 'Türkiye' }, ev);
  const { candidates } = analyzeEvent(ev, { ...details, teamStats }, offers, {});
  const by = Object.fromEntries(candidates.map((c) => [c.key, c]));
  for (const k of ['1X2@h1|home|', 'AND|1X2@h1~home~+1X2~home~|', 'OU.corners|over|9.5', 'CS|2-0|']) {
    assert.ok(by[k], `falta ${k}`);
    assert.equal(by[k].via, 'simulación');
    assert.ok(by[k].p > 0 && by[k].p < 1);
    assert.equal(by[k].x.length, FEATURES.length);
  }
  // Ganar al descanso y al final no puede ser más probable que ganar el partido.
  assert.ok(by['AND|1X2@h1~home~+1X2~home~|'].pModel < by['1X2|home|'].pBase);
  // Los resultados del 1.er tiempo suman 1.
  const h1 = ['home', 'draw', 'away'].reduce((s, x) => s + by[`1X2@h1|${x}|`].pModel, 0);
  assert.ok(Math.abs(h1 - 1) < 1e-9);
  assert.equal(by['OU.corners|over|9.5'].label, 'Más de 9.5 córners');
  assert.equal(by['AND|1X2@h1~home~+1X2~home~|'].family, familyOf(parseMarketId('AND')));
});

test('sin estadísticas del equipo: los córners solo con cuotas completas; el marcador se calibra con el mercado', () => {
  const offers = offersFromBetano(betano, { home: 'Belgium', away: 'Türkiye' }, ev);
  const { candidates } = analyzeEvent(ev, {}, offers, {});
  const by = Object.fromEntries(candidates.map((c) => [c.key, c]));
  // Sin modelo propio el resultado sale de las cuotas.
  assert.ok(Math.abs(by['1X2|home|'].p - by['1X2|home|'].pMarket) < 0.03);
  // Córners: hay cuotas de ambos lados, se usa el mercado.
  assert.ok(by['OU.corners|over|9.5']);
  assert.ok(by['AND|1X2@h1~home~+1X2~home~|'].p < by['1X2|home|'].p);
});

test('el mismo partido da siempre las mismas probabilidades simuladas', () => {
  const offers = offersFromBetano(betano, { home: 'Belgium', away: 'Türkiye' }, ev);
  const a = analyzeEvent(ev, details, offers, {}).candidates.map((c) => c.p);
  const b = analyzeEvent(ev, details, offers, {}).candidates.map((c) => c.p);
  assert.deepEqual(a, b);
});

test('el análisis se guarda en el día de la mayoría de sus partidos', async () => {
  const { analysisDate } = await import('../docs/js/analysis/engine.js');
  const at = (s) => ({ start: Date.parse(s) });
  // Uno del viernes a las 23:30 (Lima) y tres del sábado.
  assert.equal(analysisDate([at('2026-11-07T04:30:00Z'), at('2026-11-07T18:00:00Z'), at('2026-11-07T20:00:00Z'), at('2026-11-08T01:00:00Z')]), '2026-11-07');
  assert.equal(analysisDate([]), null);
});

test('blend: monótono, acotado y con peso propio para jugadores', async () => {
  const { blend } = await import('../docs/js/analysis/engine.js');
  for (const kind of ['points', 'goals', 'player']) {
    let prev = 0;
    for (const pm of [0.5, 0.6, 0.7, 0.8, 0.9, 0.97, 0.995]) {
      const p = blend(pm, 0.5, 0.55, kind);
      assert.ok(p >= prev - 1e-12, `${kind}: ${pm} -> ${p} < ${prev}`);
      prev = p;
    }
    assert.ok(prev < 0.62, `${kind} acotado: ${prev}`);
  }
  // Los jugadores pesan más que el modelo de equipo.
  assert.ok(blend(0.8, 0.5, 0.5, 'player') > blend(0.8, 0.5, 0.5, 'points') + 0.03);
  // Con el mercado aproximado (grupo incompleto) también se acota.
  assert.ok(blend(0.95, 0.546, 0.55, 'goals', { loose: true }) < 0.64); // antes, sin acotar: 0.674
});

test('goles esperados raros: se avisa con los valores en vez de "Invalid array length"', async () => {
  const { scoreMatrix } = await import('../docs/js/analysis/models.js');
  const { describeError } = await import('../docs/js/analysis/engine.js');
  assert.throws(() => scoreMatrix(NaN, 1.2), /goles esperados no válidos \(NaN, 1.2\)/);
  assert.throws(() => scoreMatrix(-1, -2), /no válidos/);
  // Muy grandes: se acotan (antes la tabla de marcadores no se podía crear).
  assert.ok(scoreMatrix(1e12, 1).length < 200);
  try {
    scoreMatrix(NaN, 1);
  } catch (e) {
    assert.match(describeError({ home: { name: 'Fulham' }, away: { name: 'Brentford' } }, e), /^Fulham vs Brentford: goles esperados no válidos \(NaN, 1\) \(models\.js:\d+\)$/);
  }
});

test('un partido anterior sin marcador ("-") no rompe el análisis', () => {
  const lastWith = (pairs) => pairs.map(([gf, ga], i) => ({ start: Date.parse('2026-09-20T12:00:00Z') - i * 7 * 864e5, home: i % 2 === 0, gf, ga, r: 'D' }));
  const d = { ...details, lastHome: lastWith([[2, 1], [NaN, NaN], [1, 1], ['3', '0'], [0, 2]]), lastAway: lastWith([[1, 0], [2, 2], [null, null], [0, 1]]) };
  const { model, candidates } = analyzeEvent(ev, d, offers(), {});
  assert.equal(model.form.home.n, 4); // el de NaN se descarta; el de texto "3"-"0" cuenta
  assert.equal(model.form.away.n, 3);
  assert.ok(candidates.length > 0 && candidates.every((c) => Number.isFinite(c.p)));
});

test('cuotas que no cuadran: se toma la más baja o no se apuesta', async () => {
  const { bestPrice } = await import('../docs/js/analysis/engine.js');
  // Betano paga 1.70 lo que Apuesta Total paga 1.08: casi seguro un mercado mal leído.
  assert.deepEqual(bestPrice({ apuestatotal: 1.08, betano: 1.7 }), { source: 'apuestatotal', price: 1.08 });
  assert.deepEqual(bestPrice({ apuestatotal: 1.4, betano: 1.47 }), { source: 'betano', price: 1.47 });
  assert.deepEqual(bestPrice({ betano: 1.47 }), { source: 'betano', price: 1.47 });
  // Las dos casas dicen cosas muy distintas del mismo mercado: no sale como candidato.
  const b = (sel, price) => ({ source: 'betano', market: '1X2', sel, line: null, price, group: 'betano|Resultado|' });
  const conflict = [...offers(), b('home', 3.1), b('draw', 3.3), b('away', 2.3)];
  const keys = analyzeEvent(ev, details, conflict, {}).candidates.map((c) => c.key);
  assert.ok(!keys.includes('1X2|home|') && !keys.includes('1X2|away|'), keys.join(' '));
  assert.ok(analyzeEvent(ev, details, offers(), {}).candidates.some((c) => c.key === '1X2|home|'));
});

test('cuotas absurdas (27 por «ambos marcan» al 90 %): fuera de picks y combinadas', async () => {
  const { consistentPrices } = await import('../docs/js/analysis/engine.js');
  const { pricesByKey } = await import('../docs/js/analysis/markets.js');
  // En la misma casa: un mercado mal leído (27) junto al bueno (1.09) no gana por ser más alto.
  const o = (source, price, group) => ({ source, market: 'BTTS', sel: 'yes', line: null, price, group });
  assert.deepEqual(pricesByKey([o('betano', 1.09, 'a'), o('betano', 27, 'b'), o('apuestatotal', 1.05, 'c')]).get('BTTS|yes|'), { betano: 1.09, apuestatotal: 1.05 });
  // Entre casas: la que no cuadra se quita (y con ella su combinada).
  assert.deepEqual(consistentPrices({ apuestatotal: 1.04, betano: 27 }), { apuestatotal: 1.04 });
  assert.deepEqual(consistentPrices({ apuestatotal: 1.4, betano: 1.47, sofascore: 1.5 }), { apuestatotal: 1.4, betano: 1.47, sofascore: 1.5 });
  // Como el 10/12: la casa trae el ganador bien (1.30) y otro mercado mal leído como ganador (18).
  const at = (sel, price, group) => ({ source: 'apuestatotal', market: 'ML', sel, line: null, price, group });
  const extra = [at('home', 1.3, 'g1'), at('away', 3.6, 'g1'), at('home', 18, 'g2'), at('away', 40, 'g2')];
  const cands = analyzeEvent(ev, details, [...offers(), ...extra], {}).candidates;
  const ml = cands.find((c) => c.key === 'ML|home|');
  assert.equal(ml.prices.apuestatotal, 1.3);
  // Ninguna apuesta con una ventaja de más del 50 % (señal de mercado mal leído).
  assert.ok(cands.every((c) => c.pBase * c.best.price <= 1.5));
});
