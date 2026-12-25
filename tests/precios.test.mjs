import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { addPriceSums, bestBets, closingOf, devig, fairOf, groupOfOdds, parseComparator, priceSums, PRICE_TEST, valueBets, verdict } from '../docs/js/analysis/fairprice.js';
import { compactDay, expandDay } from '../docs/js/data-format.js';
import { daySummary, totals } from '../docs/js/history.js';
import { buildPriceTest, priceAnalysis, readClosings, withoutRepeats } from '../docs/js/price-test.js';

const near = (a, b, e = 1e-3) => assert.ok(Math.abs(a - b) < e, `${a} ≈ ${b}`);
const PIDS = { home: 'H1', away: 'A1' };
// Respuesta del comparador armada a mano: { casa: { over, under } } en más/menos 2.5.
const item = (x) => ({ eventParticipantId: null, handicap: null, selection: null, bothTeamsToScore: null, active: true, ...x, value: String(x.value) });
const ou = (houses, line = 2.5, scope = 'FULL_TIME') =>
  Object.entries(houses).map(([id, [over, under]]) => ({ bookmakerId: Number(id), bettingType: 'OVER_UNDER', bettingScope: scope, odds: [item({ selection: 'OVER', handicap: { value: String(line) }, value: over }), item({ selection: 'UNDER', handicap: { value: String(line) }, value: under })] }));
const x12 = (houses, scope = 'FULL_TIME') =>
  Object.entries(houses).map(([id, [h, d, a]]) => ({ bookmakerId: Number(id), bettingType: 'HOME_DRAW_AWAY', bettingScope: scope, odds: [item({ eventParticipantId: 'H1', value: h }), item({ eventParticipantId: 'A1', value: a }), item({ value: d })] }));
const raw = (...odds) => ({ data: { findOddsByEventId: { odds: odds.flat() } } });
const REFS = { 16: [1.72, 2.1], 43: [1.7, 2.1], 417: [1.74, 2.12], 532: [1.71, 2.08] };

test('comparador: lee un partido real con las líneas del local', () => {
  const g = parseComparator(JSON.parse(fs.readFileSync(new URL('./fixtures/comparador/az-sturm.json', import.meta.url), 'utf8')), 'football', { home: 'MoScwoU7', away: 'EuFq1lME' });
  const best = g.get('1X2|').houses.get(660);
  assert.ok(best.home < best.away && best.draw > 2, 'AZ era favorito');
  // Hándicap: local −0.5 y visita +0.5 son la misma apuesta partida (línea del local).
  assert.deepEqual(Object.keys(g.get('HCP|-0.5').houses.get(16)).sort(), ['away', 'home']);
  // El −0.5 del local paga casi lo mismo que su victoria.
  near(g.get('HCP|-0.5').houses.get(16).home, g.get('1X2|').houses.get(16).home, 0.12);
  assert.equal(Object.keys(g.get('HCP3|-1').houses.get(16)).length, 3, 'el empate del hándicap europeo va con la línea del local');
  assert.ok(g.get('DC|').houses.get(660)['1X'] < g.get('DC|').houses.get(660).X2);
  const f = fairOf(g.get('1X2|'));
  near(f.home.p + f.draw.p + f.away.p, 1);
  assert.ok(f.home.houses >= 3);
});

test('comparador: sin saber quién es el local solo lee los mercados que no son de un equipo', () => {
  const g = parseComparator(raw(ou(REFS), x12({ 16: [1.5, 4, 6] })), 'football');
  assert.deepEqual([...g.keys()], ['OU|2.5']);
});

test('comparador: en básquet, FULL_TIME es el tiempo reglamentario y con prórroga es el partido', () => {
  const g = parseComparator(raw(ou({ 16: [1.9, 1.9] }, 220.5, 'FULL_TIME'), ou({ 16: [1.85, 1.95] }, 221.5, 'FULL_TIME_OVER_TIME'), ou({ 16: [1.9, 1.9] }, 110.5, 'FIRST_HALF')), 'basketball', PIDS);
  assert.deepEqual([...g.keys()], ['OU@reg|220.5', 'OU|221.5', 'OU@h1|110.5']);
});

test('quitar el margen: suma 1, respeta a los favoritos y descarta grupos que no cuadran', () => {
  const p = devig([1.25, 6, 13]);
  near(p[0] + p[1] + p[2], 1);
  const even = 1 / 1.25 / (1 / 1.25 + 1 / 6 + 1 / 13);
  assert.ok(p[0] > even, 'el favorito pierde menos que repartiendo parejo');
  assert.equal(devig([1.45, 1.45]), null, 'margen de 38 %: algo está mal leído');
  assert.equal(devig([2.2, 2.2]), null);
});

test('buen precio: Betano contra las otras casas, sin contarse a sí mismo', () => {
  const g = parseComparator(raw(ou({ ...REFS, 660: [1.95, 1.85] })), 'football', PIDS);
  const f = fairOf(g.get('OU|2.5'));
  const { bets, seen, checked } = valueBets(g);
  assert.equal(bets.length, 1);
  assert.equal(bets[0].sel, 'over');
  assert.equal(bets[0].group, 'principal');
  near(bets[0].edge, f.over.p * 1.95 - 1);
  assert.equal(f.over.houses, 4);
  assert.deepEqual([seen, checked], [1, 0]);
  // Con solo dos casas de referencia no hay con qué comparar.
  assert.equal(valueBets(parseComparator(raw(ou({ 16: [1.72, 2.1], 43: [1.7, 2.1], 660: [1.95, 1.85] })), 'football')).bets.length, 0);
  // Líneas enteras: pueden quedar nulas.
  assert.equal(valueBets(parseComparator(raw(ou({ ...REFS, 660: [1.95, 1.85] }, 3)), 'football')).bets.length, 0);
  // Una ventaja enorme es un precio mal leído.
  assert.equal(valueBets(parseComparator(raw(ou({ 16: [1.3, 3.5], 43: [1.3, 3.5], 417: [1.3, 3.5], 660: [1.95, 1.85] })), 'football')).bets.length, 0);
});

test('buen precio: manda la cuota leída en Betano', () => {
  const g = parseComparator(raw(ou({ ...REFS, 660: [1.95, 1.85] })), 'football', PIDS);
  const live = (o) => valueBets(g, new Map([['OU|over|2.5', o]]));
  assert.deepEqual([live(1.9).bets[0].odds, live(1.9).bets[0].live, live(1.9).held], [1.9, true, 1]);
  assert.deepEqual([live(1.75).bets.length, live(1.75).checked, live(1.75).held], [0, 1, 0], 'Betano ya la había bajado');
  assert.deepEqual([live(1.2).bets.length, live(1.2).checked], [0, 0], 'muy distinta: es otro mercado');
});

test('grupos: principal 1.35–2.00 y aparte 1.20–1.34, una apuesta por partido en cada uno', () => {
  assert.deepEqual([1.19, 1.2, 1.34, 1.35, 2, 2.01].map(groupOfOdds), [null, 'aparte', 'aparte', 'principal', 'principal', null]);
  const b = (group, edge) => ({ group, edge });
  assert.deepEqual(bestBets([b('principal', 0.02), b('aparte', 0.01), b('principal', 0.05)]), [b('principal', 0.05), b('aparte', 0.01)]);
});

const NOW = Date.parse('2026-12-25T15:00:00Z');
const event = (id, extra = {}) => ({ id, sport: 'football', state: 'pendiente', start: NOW + 3600000, home: { id: 'h', pid: 'H1', name: 'Local' }, away: { id: 'a', pid: 'A1', name: 'Visita' }, url: null, ...extra });
const RESULT = { created: '2026-12-25T15:00:00.000Z', run: '2026-12-25T15:00:00.000Z', date: '2026-12-25', events: {}, betano: {} };

test('la prueba se arma con los partidos por empezar y sobrevive a un fallo del comparador', async () => {
  const asked = [];
  const fetcher = async (id) => {
    asked.push(id);
    if (id === 'fs:roto') throw new Error('HTTP 500');
    return raw(ou({ ...REFS, 660: [1.95, 1.85] }), x12({ 16: [1.28, 5.8, 11], 43: [1.27, 5.8, 11], 417: [1.28, 6, 11.5], 532: [1.27, 5.7, 11], 660: [1.33, 5.5, 9] }));
  };
  const events = [event('fs:uno'), event('fs:roto'), event('fs:empezo', { start: NOW - 1 }), event(123), event('fs:tenis', { sport: 'tennis' })];
  const t = await buildPriceTest(events, { ...RESULT, betano: { 'fs:uno': { 'OU|over|2.5': 1.93 } } }, { now: NOW, fetcher });
  assert.deepEqual(asked.sort(), ['fs:roto', 'fs:uno']);
  assert.deepEqual([t.matches, t.compared, t.failed], [2, 1, 1]);
  assert.deepEqual(t.picks.map((p) => [p.level, p.label, p.odds, p.live]), [['principal', 'Más de 2.5 goles', 1.93, true], ['aparte', 'Gana Local', 1.33, false]]);
  const a = priceAnalysis(t);
  assert.equal(a.method, PRICE_TEST);
  assert.deepEqual(a.check, { matches: 2, compared: 1, seen: 2, checked: 1, held: 1 });
  assert.equal(await buildPriceTest([event(5)], RESULT, { now: NOW, fetcher }), null, 'sin partidos de Flashscore no hay prueba');
});

test('otra corrida del día no repite partido y grupo', () => {
  const pick = (eventId, level) => ({ eventId, level });
  const day = { analyses: [{ id: 'precio-1', method: PRICE_TEST, picks: [pick('a', 'principal')] }] };
  const again = { id: 'precio-2', method: PRICE_TEST, picks: [pick('a', 'principal'), pick('a', 'aparte'), pick('b', 'principal')] };
  assert.deepEqual(withoutRepeats(again, day).picks, [pick('a', 'aparte'), pick('b', 'principal')]);
  assert.equal(withoutRepeats({ ...again, id: 'precio-1' }, day).picks.length, 3, 'guardar otra vez el mismo análisis no lo vacía');
});

test('cierre: compara la cuota tomada con lo justo antes del partido', async () => {
  const pick = (o = {}) => ({ eventId: 'fs:x', sport: 'football', market: 'OU', sel: 'over', line: 2.5, start: NOW - 4 * 3600000, odds: 1.95, pids: ['H1', 'A1'], ...o });
  const picks = [pick(), pick({ line: 3.5 }), pick({ eventId: 'fs:falla' }), pick({ start: NOW - 3600000 })];
  const fetcher = async (id) => {
    if (id === 'fs:falla') throw new Error('sin red');
    return raw(ou({ ...REFS, 660: [1.8, 2] }));
  };
  assert.equal(await readClosings(picks, { now: NOW, fetcher }), 2);
  near(picks[0].close.p, fairOf(parseComparator(raw(ou(REFS)), 'football').get('OU|2.5')).over.p);
  assert.equal(picks[0].close.o, 1.8);
  assert.equal(picks[1].close, null, 'el comparador ya no tiene esa línea');
  assert.equal(picks[2].close, undefined, 'se reintenta en la próxima actualización');
  assert.equal(picks[3].close, undefined, 'aún no termina');
  assert.equal(closingOf(new Map(), picks[0]), null);
});

test('seguimiento: cada grupo aparte, sin sumar en los totales del día', () => {
  const pick = (key, level, status, odds, close) => ({ key, eventId: key, sport: 'football', market: 'OU', sel: 'over', line: 2.5, level, status, odds, p: 0.6, ...(close === undefined ? {} : { close }) });
  const day = (list) => ({ analyses: [{ id: 'precio-1', method: PRICE_TEST, created: 'x', check: { seen: 9, checked: 4, held: 3 }, picks: list, combos: [], events: {} }] });
  const d1 = daySummary(day([pick('a', 'principal', 'won', 1.8, { p: 0.58, o: 1.7 }), pick('b', 'principal', 'lost', 1.6, null), pick('c', 'aparte', 'won', 1.25), pick('d', 'aparte', 'pending', 1.3)]));
  assert.deepEqual([d1.n, d1.pendingAll], [0, 1], 'no suma en el día, pero sus pendientes se liquidan');
  const pr = d1.methods[PRICE_TEST].price;
  assert.deepEqual([pr.noClose, pr.seen, pr.checked, pr.held], [1, 9, 4, 3]);
  assert.equal(pr.groups.principal.n, 2);
  near(pr.groups.principal.ret, -0.2);
  near(pr.groups.principal.need, 1 / 1.8 + 1 / 1.6);
  near(pr.groups.principal.close, 0.58 * 1.8 - 1);
  assert.equal(pr.groups.aparte.n, 1);
  const t = totals({ days: { a: d1, b: d1 } });
  assert.equal(t.all.n, 0);
  assert.equal(t.methods[PRICE_TEST].price.groups.principal.n, 4);
  assert.equal(d1.methods[PRICE_TEST].price.groups.principal.n, 2, 'sumar no cambia el resumen del día');
});

test('seguimiento: el margen de error decide si ya se puede concluir', () => {
  const sums = (won, lost, odds) => priceSums([...Array(won).fill('won'), ...Array(lost).fill('lost')].map((status) => ({ status, odds, p: 0.6, level: 'principal', close: null }))).groups.principal;
  assert.equal(verdict(sums(10, 5, 1.6)).state, 'pocas');
  const v = verdict(sums(165, 85, 1.6));
  assert.equal(v.state, 'dudoso');
  near(v.roi, 0.056);
  near(v.margin, 0.094, 2e-3);
  assert.ok(v.wanted > 2000 && v.wanted < 3000);
  assert.equal(verdict(sums(700, 300, 1.6)).state, 'gana');
  assert.equal(verdict(sums(500, 500, 1.6)).state, 'pierde');
  assert.equal(verdict(undefined), null);
  assert.equal(addPriceSums(undefined, { groups: {} }).seen, 0);
});

test('los ids del comparador viajan en los datos publicados', () => {
  const ev = { ...event('fs:z'), tournament: { id: 't', name: 'Liga' }, category: { name: 'PERÚ' }, score: null };
  const [e] = expandDay(JSON.parse(JSON.stringify(compactDay({ date: '2026-12-25', sport: 'football', generated: null, events: [ev] })))).events;
  assert.deepEqual([e.home.pid, e.away.pid, e.home.name], ['H1', 'A1', 'Local']);
  const old = expandDay({ events: [{ id: 'fs:v', sp: 'football', st: 1, t: ['t', 'L', 0], c: ['X', null], h: ['1', 'A'], a: ['2', 'B'], s: 'pendiente' }] }).events[0];
  assert.equal(old.home.pid, undefined, 'datos publicados antes: sin id');
});
