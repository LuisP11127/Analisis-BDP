// Betano: lista de ligas de su API y elección de la liga de cada partido.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseLeagues, leaguesOf } from '../extension/sources/betano.js';

const DATA = {
  topLeagues: [
    { name: 'Eurocopa', regionName: 'Campeonatos', url: '/sport/basquetbol/campeonatos/eurocopa/11458/' },
    { name: 'NCAA', regionName: 'EE. UU.', url: '/sport/basquetbol/ee-uu/ncaa/443g/' },
  ],
  regionGroups: [
    {
      regions: [
        { name: 'Inglaterra', leagues: [{ name: 'Championship', url: '/sport/futbol/inglaterra/championship/2/' }, { name: 'Premier League', url: '/sport/futbol/inglaterra/premier-league/1/' }] },
        { name: 'España', leagues: [{ name: 'Segunda División', url: '/sport/futbol/espana/segunda-division/10000/' }] },
        { name: 'Colombia', leagues: [{ name: 'Categoría Primera A', url: '/sport/futbol/colombia/categoria-primera-a/16940/' }] },
        { name: 'Perú', leagues: [{ name: 'Liga1', url: '/sport/futbol/peru/liga1/17079/' }] },
        { name: 'Ucrania', leagues: [{ name: 'Premier League', url: '/sport/futbol/ucrania/premier-league/90/' }] },
      ],
    },
  ],
};

test('Betano: liga de cada partido por nombre y país', () => {
  const all = leaguesOf(DATA);
  assert.equal(all.length, 8);
  const pick = (league, country) => chooseLeagues([{ league, country }], all)[0]?.url || null;
  assert.equal(pick('Eurocup', 'EUROPA'), '/sport/basquetbol/campeonatos/eurocopa/11458/');
  assert.equal(pick('NCAA', 'ESTADOS UNIDOS'), '/sport/basquetbol/ee-uu/ncaa/443g/');
  assert.equal(pick('Primera A - Clausura - Cuadrangular', 'COLOMBIA'), '/sport/futbol/colombia/categoria-primera-a/16940/');
  assert.equal(pick('Liga 1', 'PERÚ'), '/sport/futbol/peru/liga1/17079/');
  assert.equal(pick('Premier League', 'INGLATERRA'), '/sport/futbol/inglaterra/premier-league/1/');
  assert.equal(pick('Premier League', 'UCRANIA'), '/sport/futbol/ucrania/premier-league/90/');
  assert.equal(pick('Liga desconocida', 'MARTE'), null);
  // Mismo nombre en otro país: no se empareja con la de Inglaterra.
  assert.equal(pick('Championship', 'ESCOCIA'), null);
  // Nombres distintos en Betano y en inglés (Sofascore).
  assert.equal(pick('LaLiga Hypermotion', 'ESPAÑA'), '/sport/futbol/espana/segunda-division/10000/');
  assert.equal(pick('Premier League', 'England'), '/sport/futbol/inglaterra/premier-league/1/');
  // Varias formas posibles del nombre en Betano (Arabia Saudita, Bélgica).
  const more = [...all, { name: 'Saudi Pro League', region: 'Arabia Saudita', url: '/sport/futbol/arabia-saudita/saudi-pro-league/123/' }, { name: 'Pro League', region: 'Bélgica', url: '/sport/futbol/belgica/pro-league/30/' }];
  const pick2 = (league, country) => chooseLeagues([{ league, country }], more)[0]?.url || null;
  assert.equal(pick2('Saudi Professional League', 'ARABIA SAUDÍ'), '/sport/futbol/arabia-saudita/saudi-pro-league/123/');
  assert.equal(pick2('Jupiler Pro League', 'BÉLGICA'), '/sport/futbol/belgica/pro-league/30/');
});

test('Betano: partidos reales de su API se leen con sus líneas', async () => {
  const fs = await import('node:fs');
  const { toOdds, marketTypesOf } = await import('../extension/sources/betano.js');
  const { findAll } = await import('../extension/lib/model.js');
  const { offersFromBetano } = await import('../docs/js/analysis/markets.js');
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`./fixtures/betano/${f}`, import.meta.url), 'utf8'));
  const isEvent = (o) => Array.isArray(o.markets) && o.markets.some((m) => m?.selections?.some((s) => s.price > 1));

  const euro = read('eurocopa.json');
  assert.deepEqual(marketTypesOf(euro), ['overunder', 'handicap']);
  const [ev] = findAll(euro, isEvent).map((e) => toOdds(e, 'https://www.betano.pe/sport/basquetbol/'));
  assert.equal(ev.home, 'Ulm');
  assert.equal(ev.away, 'Manresa');
  assert.equal(ev.url, 'https://www.betano.pe/live/ulm-manresa/96009316/');
  const ours = { sport: 'basketball', home: { name: 'Ratiopharm Ulm' }, away: { name: 'Manresa' } };
  const offers = offersFromBetano(ev.markets, ev, ours, false);
  const has = (market, sel, line, price) => offers.some((o) => o.market === market && o.sel === sel && o.line === line && o.price === price);
  assert.ok(has('ML', 'home', null, 1.37) && has('ML', 'away', null, 2.95), JSON.stringify(offers));
  assert.ok(has('HCP', 'home', -4.5, 1.8) && has('HCP', 'away', -4.5, 1.95), JSON.stringify(offers));
  assert.ok(has('OU', 'over', 175.5, 1.83) && has('OU', 'under', 175.5, 1.91), JSON.stringify(offers));

  const [ucl] = findAll(read('champions-overunder.json'), isEvent).map((e) => toOdds(e, 'https://www.betano.pe/sport/futbol/'));
  const goals = offersFromBetano(ucl.markets, ucl, { sport: 'football', home: { name: 'Bodo/Glimt' }, away: { name: 'Atlético Madrid' } }, false);
  assert.ok(goals.some((o) => o.market === 'OU' && o.sel === 'over' && o.line === 3.5 && o.price === 2.37), JSON.stringify(goals));
  assert.ok(goals.some((o) => o.market === 'OU' && o.sel === 'under' && o.line === 3.5 && o.price === 1.6));
});

// Partido NBA de la pestaña «Todo» (bt=6), compactado: el hándicap y el total
// vienen en tabla (una fila por línea, sin "selections" en el mercado).
test('Betano: partido NBA con todas sus líneas (pestaña «Todo», mercados en tabla)', async () => {
  const fs = await import('node:fs');
  const { toOdds, allTabOf, selectionsOf } = await import('../extension/sources/betano.js');
  const { offersFromBetano, marketProbabilities } = await import('../docs/js/analysis/markets.js');
  const j = JSON.parse(fs.readFileSync(new URL('./fixtures/betano/partido-nba.json', import.meta.url), 'utf8'));
  assert.equal(allTabOf({ data: { nonBetBuilderTabs: j.tabs } })?.id, '6');
  assert.equal(allTabOf({ data: {} }), null);
  // Formato real de la API: tableLayout.rows[].groupSelections[].selections[].
  const table = { selections: [], tableLayout: { rows: [{ title: '213.5', groupSelections: [{ selections: [{ name: 'Más de', price: 1.9 }, { name: 'Menos', price: 1.9 }] }] }] } };
  assert.deepEqual(selectionsOf(table).map((s) => s.handicap), [213.5, 213.5]);

  // Un mercado repetido (sale en varias secciones) se cuenta una vez.
  const item = toOdds({ ...j.event, markets: [...j.markets, j.markets[1]] }, 'https://www.betano.pe/');
  assert.equal(item.markets.length, j.markets.length);
  assert.equal(item.url, 'https://www.betano.pe/cuotas-de-partido/washington-wizards-indiana-pacers/96529970/');
  const offers = offersFromBetano(item.markets, item, { sport: 'basketball', home: item.home, away: item.away });
  const lines = (market) => new Set(offers.filter((o) => o.market === market).map((o) => o.line)).size;
  assert.equal(lines('HCP'), 40);
  assert.equal(lines('OU'), 40);
  assert.equal(lines('OU:home'), 25);
  assert.equal(lines('OU:away'), 25);
  const has = (market, sel, line, price) => offers.some((o) => o.market === market && o.sel === sel && o.line === line && o.price === price);
  assert.ok(has('HCP', 'home', 5.5, 1.9) && has('HCP', 'away', 5.5, 1.91));
  assert.ok(has('HCP', 'home', -15.5, 7.3) && has('HCP', 'away', -15.5, 1.05));
  assert.ok(has('OU', 'over', 232.5, 1.88) && has('OU', 'under', 232.5, 1.93));
  assert.ok(has('OU.threes:home', 'over', 12.5, 1.72) && has('1X2@reg', 'draw', null, 11.5));
  // Cada línea forma su propio grupo (probabilidad sin margen).
  const p = marketProbabilities(offers);
  assert.equal([...p.keys()].filter((k) => k.startsWith('HCP|')).length, 80);
  assert.ok(Math.abs(p.get('OU|over|232.5') - 0.507) < 0.01);
});

// Partido de fútbol de la pestaña «Todo» (bt=13), 77 de sus mercados: goles,
// córners, tarjetas y hándicaps con todas sus líneas.
test('Betano: partido de fútbol con todas sus líneas (pestaña «Todo»)', async () => {
  const fs = await import('node:fs');
  const { toOdds, allTabOf } = await import('../extension/sources/betano.js');
  const { offersFromBetano } = await import('../docs/js/analysis/markets.js');
  const j = JSON.parse(fs.readFileSync(new URL('./fixtures/betano/partido-futbol.json', import.meta.url), 'utf8'));
  assert.equal(allTabOf({ data: { nonBetBuilderTabs: j.tabs } })?.id, '13');
  const item = toOdds({ ...j.event, markets: j.markets }, 'https://www.betano.pe/');
  // "Fulham Total de goles" es una tabla con la columna de cada equipo sin título: se deja fuera.
  assert.equal(item.markets.length, j.markets.length - 1);
  assert.ok(!item.markets.some((m) => m.name === 'Fulham Total de goles'));
  const stats = {};
  const offers = offersFromBetano(item.markets, item, { sport: 'football', home: item.home, away: item.away }, false, stats);
  const lines = (market) => [...new Set(offers.filter((o) => o.market === market).map((o) => o.line))].sort((a, b) => a - b);
  assert.deepEqual(lines('OU'), [0.5, 1.5, 2, 2.5, 3, 3.5, 4.5, 5.5, 6.5]); // normal y asiático
  assert.equal(lines('OU.corners').length, 16); // 4.5 a 18.5 y el asiático 10
  assert.deepEqual(lines('OU.cards'), [2.5, 3.5, 4, 4.5, 5.5, 6.5]);
  assert.deepEqual(lines('OU.corners:home'), [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5]);
  assert.deepEqual(lines('HCP'), [-0.5, 0, 0.5, 1]);
  assert.deepEqual(lines('HCP3'), [-2, -1, 1, 2, 3]);
  const has = (market, sel, line, price) => offers.some((o) => o.market === market && o.sel === sel && o.line === line && o.price === price);
  assert.ok(has('OU', 'over', 2.5, 1.75) && has('OU', 'under', 2.5, 2.1));
  assert.ok(has('HCP', 'home', 0, 2.18) && has('HCP', 'away', 0, 1.72) && has('HCP', 'away', 1, 3.6));
  assert.ok(has('HCP3', 'home', -2, 14) && has('HCP3', 'draw', -2, 7.9) && has('HCP3', 'away', -2, 1.13));
  assert.ok(has('HCP3@h1', 'away', -1, 1.31) && has('OU.cards@h1', 'over', 0.5, 1.3));
  assert.ok(has('FIRST.corners', 'home', null, 1.9) && has('BTTS.cards', 'yes', null, 1.21));
  // "Total de goles" con rangos 0-2, 0-3... no es el marcador exacto.
  assert.ok(has('CNT', '0-2', null, 2.1) && !offers.some((o) => o.market === 'CS'));
  // "Tarjeta mostrada en ambos tiempos" y "Tarjeta Roja Directa" no son Más/Menos de tarjetas.
  assert.ok(!has('OU.cards', 'over', 0.5, 1.42) && !has('OU.reds', 'over', 0.5, 7.3));
  assert.ok(stats.ok >= 70, JSON.stringify(stats));
});
