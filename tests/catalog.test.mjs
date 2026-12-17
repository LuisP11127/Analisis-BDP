import assert from 'node:assert/strict';
import test from 'node:test';
import { labelOf, marketId, parseMarket, parseMarketId, swapSelection } from '../docs/js/analysis/catalog.js';
import { evaluate } from '../docs/js/analysis/outcomes.js';
import { AWAY, fixtureMarkets, HOME } from './catalog-fixture.mjs';

const keysOf = (r) => (r?.outcomes || []).map((o) => `${o.market}|${o.sel}|${o.line ?? ''}`);
const parse = (name, sels, sport = 'football', home = HOME, away = AWAY) =>
  parseMarket(
    name,
    sels.map((s, i) => (typeof s === 'string' ? { name: s, price: 1.5 + i / 10 } : s)),
    { sport, home, away },
  );

test('reconoce los mercados de Betano de todos los deportes (lista del Excel)', () => {
  const markets = fixtureMarkets();
  assert.equal(markets.length, 865);
  const counts = {};
  const unknown = [];
  for (const m of markets) {
    const r = parseMarket(m.name, m.selections, { sport: m.sport, home: HOME, away: AWAY });
    const kind = !r ? 'ignorado' : r.unsupported || 'ok';
    counts[kind] = (counts[kind] || 0) + 1;
    if (kind === 'unknown') unknown.push(m.rawName);
  }
  assert.ok(counts.ok >= 620, JSON.stringify(counts));
  // Sin reconocer solo queda uno cuyas selecciones no aparecen en el Excel.
  assert.deepEqual(unknown, ['Córners del Primer Tiempo - Triples']);
  // Los que no se modelan son mercados de jugador, de torneo o sucesos sin datos.
  assert.ok(counts.player >= 140 && counts.outright >= 25 && counts.special <= 70, JSON.stringify(counts));
});

test('mercados principales con las claves de siempre', () => {
  assert.deepEqual(keysOf(parse('Resultado del partido', ['1', 'X', '2'])), ['1X2|home|', '1X2|draw|', '1X2|away|']);
  assert.deepEqual(keysOf(parse('Goles totales Más/Menos', ['Más de 2.5', 'Menos 2.5'])), ['OU|over|2.5', 'OU|under|2.5']);
  assert.deepEqual(keysOf(parse('Doble oportunidad', ['1X', '12', '2X'])), ['DC|1X|', 'DC|12|', 'DC|X2|']);
  assert.deepEqual(keysOf(parse('Ambos equipos anotan', ['Sí', 'No'])), ['BTTS|yes|', 'BTTS|no|']);
  assert.equal(parse('Resultado del partido SuperCuotas', ['1']), null);
});

test('estadísticas, periodos y equipos', () => {
  assert.deepEqual(keysOf(parse('Más/Menos Córners', ['Más de 8.5', 'Menos 8.5'])), ['OU.corners|over|8.5', 'OU.corners|under|8.5']);
  assert.deepEqual(keysOf(parse(`${HOME} - Goles totales Más/Menos`, ['Más de 1.5', 'Menos 1.5'])), ['OU:home|over|1.5', 'OU:home|under|1.5']);
  assert.deepEqual(keysOf(parse(`Primer Tiempo ${AWAY} Más/Menos Córners`, ['Más de 2.5', 'Menos 2.5'])), ['OU.corners@h1:away|over|2.5', 'OU.corners@h1:away|under|2.5']);
  // Los totales de otras estadísticas ya no se confunden con goles.
  assert.deepEqual(keysOf(parse('Total de Faltas Cometidas', ['Más de 22.5', 'Menos 22.5'])), ['OU.fouls|over|22.5', 'OU.fouls|under|22.5']);
  assert.deepEqual(keysOf(parse('Total de rebotes en el partido', ['Más de 88.5', 'Menos 88.5'], 'basketball')), ['OU.reb|over|88.5', 'OU.reb|under|88.5']);
  assert.deepEqual(keysOf(parse('Total de Minutos de penalización', ['Más de 16.5', 'Menos 16.5'], 'ice-hockey')), ['OU.pim|over|16.5', 'OU.pim|under|16.5']);
  // Hockey: el resultado con empate es el del tiempo reglamentario.
  assert.deepEqual(keysOf(parse('Ganador', [HOME, 'Empate', AWAY], 'ice-hockey')), ['1X2@reg|home|', '1X2@reg|draw|', '1X2@reg|away|']);
  assert.deepEqual(keysOf(parse('5 entradas completas - Total de Runs', ['Más de 4.5', 'Menos 4.5'], 'baseball')), ['OU@i1-5|over|4.5', 'OU@i1-5|under|4.5']);
});

test('nombres de Apuesta Total', () => {
  assert.deepEqual(keysOf(parse('1ra mitad: 1x2', [HOME, 'Empate', AWAY])), ['1X2@h1|home|', '1X2@h1|draw|', '1X2@h1|away|']);
  assert.deepEqual(keysOf(parse(`${AWAY}: Total de goles`, ['Más de 1.5', 'Menos de 1.5'])), ['OU:away|over|1.5', 'OU:away|under|1.5']);
  assert.deepEqual(keysOf(parse(`${HOME}: Mantendrá portería a cero`, ['Sí', 'No'])), ['OU:away|under|0.5', 'OU:away|over|0.5']);
  assert.deepEqual(keysOf(parse('Goles exactos', ['No hay goles', '1 Gol', '2 Goles'])), ['CNT|0|', 'CNT|1|', 'CNT|2|']);
  assert.deepEqual(keysOf(parse('Total tiros de esquina (asiático)', ['Más de 9.25', 'Menos de 9.25'])), ['OU.corners|over|9.25', 'OU.corners|under|9.25']);
  assert.deepEqual(keysOf(parse('Mitad/Final', [`${HOME}/${HOME}`, `${HOME}/${AWAY}`])), ['AND|1X2@h1~home~+1X2~home~|', 'AND|1X2@h1~home~+1X2~away~|']);
  assert.deepEqual(keysOf(parse('1er set: Marcador exacto', [`${HOME} 6:1`, `${AWAY} 6:1`], 'tennis')), ['CS@s1|6-1|', 'CS@s1|1-6|']);
  assert.deepEqual(keysOf(parse('Ganador 1er Inning', [HOME, 'Empate', AWAY], 'baseball')), ['1X2@i1|home|', '1X2@i1|draw|', '1X2@i1|away|']);
  assert.deepEqual(keysOf(parse('Margen de victoria (incl. prórroga)', [`${HOME} gana por 1 a 2`, `${AWAY} gana por 3 a 6`], 'basketball')), ['MRG|home:1-2|', 'MRG|away:3-6|']);
});

test('equipos al revés: se da vuelta cada selección', () => {
  const sw = (m, s, l) => {
    const x = swapSelection(parseMarketId(m), s, l);
    return `${marketId(x.spec)}|${x.sel}|${x.line ?? ''}`;
  };
  assert.equal(sw('HCP', 'home', -1.5), 'HCP|away|1.5');
  assert.equal(sw('OU.corners:home', 'over', 4.5), 'OU.corners:away|over|4.5');
  assert.equal(sw('CS', 'home!1-0,2-1', null), 'CS|away!0-1,1-2|');
  assert.equal(sw('AND', '1X2@h1~home~+DC~1X~', null), 'AND|1X2@h1~away~+DC~X2~|');
  assert.equal(sw('MRG', 'home:3+', null), 'MRG|away:3+|');
});

// Partido de prueba: 2-1 (1-0 al descanso), córners 6-3, goles a los 20', 55' y 80'.
const REC = {
  sport: 'football',
  state: 'finalizado',
  per: [
    [1, 0],
    [1, 1],
  ],
  nReg: 2,
  final: [2, 1],
  events: [
    { k: 'goal', team: 'home', min: 20 },
    { k: 'card', team: 'away', min: 30 },
    { k: 'goal', team: 'away', min: 55 },
    { k: 'goal', team: 'home', min: 80 },
  ],
  stats: { corners: { ft: [6, 3], h1: [4, 1], h2: [2, 2] }, cards: { ft: [0, 1] } },
};

test('liquida con el registro del partido', () => {
  const ev = (m, s, l = null) => evaluate(m, s, l, REC);
  assert.equal(ev('1X2', 'home'), 'won');
  assert.equal(ev('OU', 'over', 2.5), 'won');
  assert.equal(ev('OU', 'under', 3.5), 'won');
  assert.equal(ev('OU', 'over', 3), 'void');
  assert.equal(ev('OU', 'over', 2.75), 'half_won');
  assert.equal(ev('HCP', 'home', -1), 'void');
  assert.equal(ev('HCP', 'home', -1.25), 'half_lost');
  assert.equal(ev('OU.corners', 'over', 8.5), 'won');
  assert.equal(ev('OU.corners@h1:home', 'over', 3.5), 'won');
  assert.equal(ev('1X2.corners', 'home'), 'won');
  assert.equal(ev('PMAX@halves', 'h2'), 'won');
  assert.equal(ev('AND', '1X2@h1~home~+1X2~home~'), 'won');
  assert.equal(ev('AND', '1X2@h1~home~+1X2~home~+OU~under~1.5'), 'lost');
  assert.equal(ev('OR', '!BTTS~yes~+OU~over~2.5'), 'lost');
  assert.equal(ev('CS', '2-1'), 'won');
  assert.equal(ev('CS', 'home!1-0,2-0'), 'won');
  assert.equal(ev('MRG', 'home:1'), 'won');
  assert.equal(ev('FIRST', 'home'), 'won');
  assert.equal(ev('LAST', 'home'), 'won');
  assert.equal(ev('FGT', '20-30'), 'won');
  assert.equal(ev('OU@m0-32', 'over', 0.5), 'won');
  assert.equal(ev('COMEBACK:away', 'yes'), 'lost');
  assert.equal(ev('SCOREALL@halves:home', 'yes'), 'won');
  assert.equal(ev('WINALL@halves:home', 'yes'), 'lost');
  assert.equal(ev('OU.shots', 'over', 10.5), null, 'sin datos de tiros no se liquida');
  assert.equal(evaluate('1X2', 'home', null, { ...REC, state: 'cancelado', voidable: true }), 'void');
});

test('etiquetas en español para cualquier mercado', () => {
  const names = { home: 'Universitario', away: 'Alianza' };
  assert.equal(labelOf('OU.corners@h1:home', 'over', 4.5, 'football', names), 'Más de 4.5 córners de Universitario (1.er tiempo)');
  assert.equal(labelOf('HCP', 'away', 1.5, 'football', names), 'Alianza -1.5 (hándicap)');
  assert.equal(labelOf('OU@i1-5', 'under', 4.5, 'baseball', names), 'Menos de 4.5 carreras (primeras 5 entradas)');
});

test('hándicap 1x2 con varias líneas en el mismo mercado (Apuesta Total)', async () => {
  const { parseMarket } = await import('../docs/js/analysis/catalog.js');
  const names = ['Local FC -2', 'Empate, Local FC -2', 'Visita FC +2', 'Local FC -1', 'Empate, Local FC -1', 'Visita FC +1'];
  const r = parseMarket('Hándicap 1x2', names.map((name, i) => ({ name, price: 2 + i, line: 0 })), { sport: 'football', home: 'Local FC', away: 'Visita FC' });
  assert.deepEqual(r.outcomes.map((o) => `${o.sel} ${o.line}`), ['home -2', 'draw -2', 'away -2', 'home -1', 'draw -1', 'away -1']);
  const { evaluate } = await import('../docs/js/analysis/outcomes.js');
  const rec = (h, a) => ({ sport: 'football', state: 'finalizado', final: [h, a], per: [[h, a], [0, 0]], nReg: 2 });
  // Local -1: gana por 2 o más; empate -1: gana por 1 exacto; visita +1: el local no gana.
  assert.equal(evaluate('HCP3', 'home', -1, rec(2, 0)), 'won');
  assert.equal(evaluate('HCP3', 'home', -1, rec(1, 0)), 'lost');
  assert.equal(evaluate('HCP3', 'draw', -1, rec(1, 0)), 'won');
  assert.equal(evaluate('HCP3', 'away', -1, rec(1, 1)), 'won');
  assert.equal(evaluate('HCP3', 'away', -1, rec(1, 0)), 'lost');
});

test('regresiones de catálogo: QA38 hockey BTTS, Hándicap - Triples y Hándicap 1.er tiempo con empate', async () => {
  const { parseMarket } = await import('../docs/js/analysis/catalog.js');
  const names = { home: 'Universitario', away: 'Alianza' };
  // Hockey: "(incl. tiempo extra)" en "Ambos equipos marcan" es BTTS, no OT (¿habrá prórroga?).
  const hk = parseMarket('Ambos equipos marcan (incl. tiempo extra)', [{ name: 'Sí', price: 1.15 }, { name: 'No', price: 4.8 }], { sport: 'ice-hockey', home: 'Rangers', away: 'Bruins' });
  assert.deepEqual(keysOf(hk), ['BTTS|yes|', 'BTTS|no|']);
  // Fútbol: "Hándicap - Triples" es hándicap 1x2 de goles, no triples de básquet.
  const tri = parseMarket(
    'Hándicap - Triples',
    [{ name: 'Universitario (-1)', price: 2.5 }, { name: 'Empate (-1)', price: 3.4 }, { name: 'Alianza (+1)', price: 2.6 }],
    { sport: 'football', ...names },
  );
  assert.deepEqual(keysOf(tri), ['HCP3|home|-1', 'HCP3|draw|-1', 'HCP3|away|-1']);
  // Fútbol: "Hándicap Primer Tiempo" con opción de empate se promueve a HCP3@h1 (no HCP asiático).
  const ht = parseMarket(
    'Hándicap Primer Tiempo',
    [{ name: 'Universitario (-1)', price: 4.2 }, { name: 'Empate (-1)', price: 2.9 }, { name: 'Alianza (+1)', price: 1.55 }],
    { sport: 'football', ...names },
  );
  assert.deepEqual(keysOf(ht), ['HCP3@h1|home|-1', 'HCP3@h1|draw|-1', 'HCP3@h1|away|-1']);
  // Etiqueta explícita para hándicap asiático entero frente a .5 y 1x2.
  assert.equal(labelOf('HCP', 'away', -2, 'football', names), 'Alianza +2 (hándicap asiático)');
  assert.equal(labelOf('HCP3', 'away', -2, 'football', names), 'Alianza +2 (hándicap 1x2)');
});

test('"Hándicap - Triples" es 3 vías salvo en básquet, donde son triples', () => {
  const sels = [{ name: 'Universitario -1.5', price: 1.9 }, { name: 'Alianza Lima +1.5', price: 1.9 }];
  const bkt = parseMarket('Hándicap de triples', sels, { sport: 'basketball', home: 'Universitario', away: 'Alianza Lima' });
  assert.ok(bkt.outcomes.every((o) => o.market.includes('.threes')), JSON.stringify(bkt.outcomes.map((o) => o.market)));
  const fut = parseMarket('Hándicap - Triples', [{ name: 'Universitario (-1)', price: 2.1 }, { name: 'Empate (-1)', price: 3.4 }, { name: 'Alianza Lima (+1)', price: 2.9 }], { sport: 'football', home: 'Universitario', away: 'Alianza Lima' });
  assert.ok(fut.outcomes.every((o) => o.market === 'HCP3'));
});

test('Apuesta Total: tiros, faltas, primero/último y combinados raros', () => {
  const ctx = { sport: 'football', home: 'Udinese', away: 'Frosinone' };
  const P = (name, sels) => {
    const r = parseMarket(name, sels.map(([n, p]) => ({ name: n, price: p })), ctx);
    return r?.unsupported ? `NO:${r.unsupported}` : [...new Set(r.outcomes.map((o) => o.market))].join(',');
  };
  const one = [['Udinese', 2], ['Empate', 3], ['Frosinone', 4]];
  const ou = [['Más de 10.5', 1.9], ['Menos de 10.5', 1.9]];
  const yn = [['Sí', 1.9], ['No', 1.9]];
  const two = [['Udinese', 1.8], ['Frosinone', 2]];
  assert.equal(P('1X2 Fouls', one), '1X2.fouls');
  assert.equal(P('Total de Disparos 1X2', one), '1X2.shots');
  assert.equal(P('Total de disparos a puerta: 1x2', one), '1X2.shots_on');
  assert.equal(P('Udinese: Disparos totales', ou), 'OU.shots:home');
  assert.equal(P('1ra Mitad: Disparos a puerta', ou), 'OU.shots_on@h1');
  assert.equal(P('Primer Corner', two), 'FIRST.corners');
  assert.equal(P('Última tarjeta recibida', two), 'LAST.cards');
  assert.equal(P('2da mitad: Primer gol', [['Udinese', 1.8], ['Ninguno', 9], ['Frosinone', 2]]), 'FIRST@h2');
  assert.equal(P('Udinese: 2da mitad mantendrá portería en cero', yn), 'OU@h2:away');
  assert.equal(P('Udinese: Anotará en ambas mitades', yn), 'SCOREALL@halves:home');
  for (const n of ['Empate o sin goles', 'Ambas mitades menos de 1.5', 'Tarjetas mostradas en ambas mitades']) assert.equal(P(n, yn), 'NO:special', n);
  assert.equal(P('Equipo gana o más 2.5', [['Udinese', 3]]), 'NO:special');
});

test('Betano fútbol: jugadores, «primeros» y carreras sin datos no se leen como totales', () => {
  const ctx = { sport: 'football', home: 'Fulham', away: 'Brentford FC' };
  const P = (name, sels) => {
    const r = parseMarket(name, sels.map((n, i) => ({ name: n, price: 1.5 + i / 10 })), ctx);
    return r?.unsupported ? `NO:${r.unsupported}` : [...new Set(r.outcomes.map((o) => o.market))].join(',');
  };
  const plus = ['1+', '2+', '3+'];
  for (const n of ['Alex Iwobi Asistencias totales', 'Sepp van den Berg Total de pases', 'Manuel Ángel Tackles totales', 'El Hadji Malick Diouf Faltas cometidas', 'Rodri Faltas ganadas'])
    assert.equal(P(n, plus), 'NO:player', n);
  // Los del partido y de cada equipo siguen leyéndose.
  const ou = ['Más de 11.5', 'Menos 11.5'];
  assert.equal(P('Total de Faltas Cometidas', ou), 'OU.fouls');
  assert.equal(P('Brentford FC Total de Faltas Cometidas', ou), 'OU.fouls:away');
  assert.equal(P('Fulham Tackles totales', ou), 'OU.tackles:home');
  assert.equal(P('Rangos de Tiros al Arco', ['0', '1-3', '4-6', '7+']), 'CNT.shots_on');
  const teams = ['Fulham', 'Brentford FC'];
  for (const n of ['Primer Remate a portería', 'Primer Saque de meta', 'Primer Saque de banda', 'Primer Offside']) assert.equal(P(n, teams), 'NO:special', n);
  assert.equal(P('Equipo que Recibe la Próxima Amonestación 1', ['Fulham', 'Sin Amonestaciones', 'Brentford FC']), 'FIRST.cards');
  assert.equal(P('Equipo que Recibe la Próxima Amonestación 2', ['Fulham', 'Sin Amonestaciones', 'Brentford FC']), 'NO:special');
  assert.equal(P('Carrera a X córners', ['Fulham a 3', 'Brentford FC a 3', 'Ninguno a 3', 'Fulham a 5']), 'NO:special');
  assert.equal(P('Carrera a X Tarjetas', ['Fulham a 2', 'Brentford FC a 2', 'Ninguno a 2']), 'NO:special');
});

test('Betano NCAA: «Ganar ambas mitades» no es el ganador del partido', () => {
  const r = parseMarket('Ganar ambas mitades', [{ name: 'Fordham Rams', price: 1.7 }, { name: 'Ninguno', price: 2.15 }, { name: 'Bryant Bulldogs', price: 27 }], { sport: 'basketball', home: 'Fordham Rams', away: 'Bryant Bulldogs' });
  assert.deepEqual(r.outcomes.map((o) => `${o.spec.t}@${o.spec.scope}:${o.spec.team} ${o.sel}`), ['WINALL@halves:home yes', 'WINALL@halves:null no', 'WINALL@halves:away yes']);
});

test('Betano NHL: penalizaciones no se leen como goles', () => {
  const ctx = { sport: 'ice-hockey', home: 'Tampa Bay Lightning', away: 'Boston Bruins' };
  const P = (name, sels) => {
    const r = parseMarket(name, sels.map((n, i) => ({ name: n, price: 1.4 + i / 2 })), ctx);
    return r?.unsupported ? `NO:${r.unsupported}` : [...new Set(r.outcomes.map((o) => o.market))].join(',');
  };
  assert.equal(P('Penalización mayor', ['1+', '3+']), 'NO:special');
  assert.equal(P('Total de penalizaciones de 2 minutos', ['8+', '9+', '10+']), 'NO:special');
  assert.equal(P('Tampa Bay Lightning - Total de penalizaciones de 2 minutos', ['3+', '4+']), 'NO:special');
  assert.equal(P('Total de tiros a portería', ['51+', '54+']), 'OU.sog');
  assert.equal(P('Periodo 1 - Tampa Bay Lightning Total de goles', ['Más de 0.5', 'Menos 0.5']), 'OU@p1:home');
});

test('Betano fútbol: remates y tiros de un jugador (1+, 2+...) no son del partido ni del equipo', () => {
  const ctx = { sport: 'football', home: 'Heart of Midlothian FC', away: 'Borac Banja Luka' };
  const P = (name, sels) => {
    const r = parseMarket(name, sels.map((n, i) => ({ name: n, price: 1.3 + i })), ctx);
    return r?.unsupported ? `NO:${r.unsupported}` : [...new Set(r.outcomes.map((o) => o.market))].join(',');
  };
  const plus = ['1+', '2+', '3+'];
  // "Luka" de "Luka Juricic" coincide con "Borac Banja Luka": antes salía "remates de Borac Banja Luka".
  for (const n of ['Luka Juricic Remates totales - Primer Tiempo', 'Claudio Braga Tiros Al Arco - Primer Tiempo', 'Jorginho Remates totales - Primer Tiempo', 'Siniša Saničanin Tiros Al Arco - Primer Tiempo'])
    assert.equal(P(n, plus), 'NO:player', n);
  // Los del partido y de cada equipo con 1+, 2+... (NHL) siguen leyéndose.
  const nhl = { sport: 'ice-hockey', home: 'Tampa Bay Lightning', away: 'Boston Bruins' };
  assert.equal(parseMarket('Total de tiros a portería', [{ name: '51+', price: 1.45 }], nhl).outcomes[0].market, 'OU.sog');
  assert.equal(parseMarket('Boston Bruins Tiros a portería', [{ name: '23+', price: 1.4 }], nhl).outcomes[0].market, 'OU.sog:away');
  assert.equal(P('Primer Tiempo Tiros al Arco', ['Más de 4.5', 'Menos 4.5']), 'OU.shots_on@h1');
});

test('«Ganador de todos los cuartos» y «Ambos anotan en todos los periodos» no son el ganador ni ambos anotan', () => {
  const b = { sport: 'basketball', home: 'Sacramento Kings', away: 'Minnesota Timberwolves' };
  const h = { sport: 'ice-hockey', home: 'Seattle Kraken', away: 'Washington Capitals' };
  const M = (ctx, name, sels) => {
    const r = parseMarket(name, sels.map((n, i) => ({ name: n, price: 2 + i })), ctx);
    return r?.unsupported ? `NO:${r.unsupported}` : [...new Set(r.outcomes.map((o) => o.market))].join(',');
  };
  assert.equal(M(b, 'Ganador de todos los cuartos', ['Sacramento Kings', 'Minnesota Timberwolves']), 'WINALL@periods:home,WINALL@periods:away');
  assert.equal(M(b, 'Ganador de cada cuarto', ['Sacramento Kings', 'Minnesota Timberwolves']), 'WINALL@periods:home,WINALL@periods:away');
  for (const n of ['Ambos equipos anotan en todos los periodos', 'Ambos equipos anotan en cada periodo', 'Ambos equipos anotan en los 3 periodos']) assert.equal(M(h, n, ['Sí', 'No']), 'NO:special', n);
  // El número del periodo no es "2+ goles".
  assert.equal(M(h, 'Periodo 2 - Ambos equipos anotan', ['Sí', 'No']), 'BTTS@p2');
  assert.equal(M(h, 'Ambos equipos anotan  2+ Goles', ['Sí', 'No']), 'BTTS#2');
});

test('Apuesta Total: multigoles, mitad con más goles del equipo, tarjetas exactas, 1ra mitad o final, sin tiempo extra', () => {
  const f = { sport: 'football', home: 'Frosinone', away: 'SS Lazio' };
  const M = (ctx, name, sels) => {
    const r = parseMarket(name, sels.map((n, i) => ({ name: n, price: 1.5 + i })), ctx);
    return r?.unsupported ? `NO:${r.unsupported}` : r.outcomes.map((o) => `${o.market} ${o.sel}`).join(', ');
  };
  assert.equal(M(f, 'Multigoles (Rango de goles)', ['Menos de 2 goles', '2 o 3 goles', 'Más de 3 goles']), 'CNT 0-1, CNT 2-3, CNT 4+');
  assert.equal(M(f, 'Frosinone: Mitad con más goles Equipo', ['1ra Mitad', 'Ninguno', '2da Mitad']), 'PMAX@halves:home h1, PMAX@halves:home tie, PMAX@halves:home h2');
  assert.equal(M(f, 'Mitad con más esquinas', ['Empate', '1ra Mitad', '2da Mitad']), 'PMAX.corners@halves tie, PMAX.corners@halves h1, PMAX.corners@halves h2');
  assert.equal(M(f, 'SS Lazio: Tarjetas exactas', ['0', '1', '3+']), 'CNT.cards:away 0, CNT.cards:away 1, CNT.cards:away 3+');
  assert.equal(M(f, 'Goles en el segundo tiempo', ['No hay goles', '1 Gol', '3+ Goles']), 'CNT@h2 0, CNT@h2 1, CNT@h2 3+');
  // "1ra mitad o tiempo completo" no es el 1X2 de la 1.ª mitad (se gana con cualquiera de los dos).
  assert.equal(M(f, '1ra mitad o tiempo completo', ['Frosinone']), 'OR 1X2@h1~home~+1X2~home~');
  const h = { sport: 'ice-hockey', home: 'Tampa Bay Lightning', away: 'Calgary Flames' };
  assert.equal(M(h, 'Total de Goles (Excluyendo Tiempo Extra)', ['Más de 6.5', 'Menos de 6.5']), 'OU@reg over, OU@reg under');
});
