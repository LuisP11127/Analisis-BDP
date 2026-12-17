import assert from 'node:assert/strict';
import test from 'node:test';
import { bestByName, matchEvent, similarity } from '../docs/js/analysis/matching.js';

test('reconoce el mismo equipo con nombres distintos', () => {
  assert.ok(similarity('CA Independiente', 'Independiente') >= 0.85);
  assert.ok(similarity('Instituto AC Cordoba', 'Instituto') >= 0.85);
  assert.ok(similarity('Bélgica', 'Belgium') === 1);
  assert.ok(similarity('Turquía', 'Türkiye') === 1);
  assert.ok(similarity('Países Bajos', 'Netherlands') === 1);
  assert.ok(similarity('Manchester Utd', 'Manchester United') >= 0.85);
  assert.ok(similarity('Club Universitario de Deportes', 'Universitario') >= 0.85);
  assert.ok(similarity('Carlos Alcaraz', 'C. Alcaraz') === 1);
  assert.ok(similarity('Carlos Alcaraz', 'Alcaraz C.') === 1);
});

test('no confunde equipos distintos ni categorías', () => {
  assert.ok(similarity('Manchester United', 'Manchester City') < 0.6);
  assert.equal(similarity('Belgium W', 'Belgium'), 0);
  assert.equal(similarity('Barcelona B', 'Barcelona'), 0);
  assert.equal(similarity('Peru U20', 'Peru'), 0);
  assert.ok(similarity('Real Madrid', 'Real Sociedad') < 0.6);
});

const sofa = { id: 9, start: Date.parse('2026-10-02T20:15:00Z'), home: { name: 'Independiente' }, away: { name: 'Instituto' } };

test('empareja por hora y nombres, y detecta equipos invertidos', () => {
  const list = [
    { eventId: 'a', start: Date.parse('2026-10-02T20:15:00Z'), home: 'River Plate', away: 'Boca Juniors' },
    { eventId: 'b', start: Date.parse('2026-10-02T20:15:00Z'), home: 'CA Independiente', away: 'Instituto AC Cordoba' },
    { eventId: 'c', start: Date.parse('2026-10-03T20:15:00Z'), home: 'CA Independiente', away: 'Instituto AC Cordoba' },
  ];
  assert.equal(matchEvent(sofa, list).item.eventId, 'b');
  const swapped = [{ eventId: 'd', start: sofa.start, home: 'Instituto AC Cordoba', away: 'CA Independiente' }];
  const m = matchEvent(sofa, swapped);
  assert.equal(m.item.eventId, 'd');
  assert.equal(m.swapped, true);
  assert.equal(matchEvent(sofa, [list[2]]), null, 'otro día no debe emparejar');
});

test('busca equipos de Understat por nombre', () => {
  const items = [{ team: 'Manchester United' }, { team: 'Manchester City' }, { team: 'Wolverhampton Wanderers' }];
  assert.equal(bestByName('Manchester United', items).team, 'Manchester United');
  assert.equal(bestByName('Wolverhampton', items).team, 'Wolverhampton Wanderers');
  assert.equal(bestByName('Liverpool', items), null);
});

test('clubes con nombre de país y universidades traducidas', async () => {
  const { matchEvent } = await import('../docs/js/analysis/matching.js');
  const t = Date.parse('2026-12-09T20:00:00Z');
  const ok = (h, a, H, A) => Boolean(matchEvent({ start: t, home: { name: h }, away: { name: a } }, [{ start: t, home: H, away: A }]));
  assert.ok(ok('Andorra', 'Mallorca', 'FC Andorra', 'RCD Mallorca'));
  assert.ok(ok('Granada', 'Tenerife', 'Granada CF', 'Tenerife'));
  assert.ok(ok('East Carolina', 'Coastal Carolina', 'Carolina del Este', 'Carolina Costera'));
  assert.ok(ok('Georgia State', 'Kennesaw State', 'Estado de Georgia', 'Estado de Kennesaw'));
  assert.ok(ok('Brigham Young', 'Utah State', 'BYU', 'Utah State'));
  assert.ok(ok('Peru', 'Chile', 'Perú', 'Chile'));
  assert.ok(!ok('Andorra', 'Mallorca', 'Andorra la Vella', 'Sevilla'));
});

test('emparejado: nombres en español frente al de la casa, letras nórdicas y un solo equipo igual a la misma hora', async () => {
  const { matchEvent } = await import('../docs/js/analysis/matching.js');
  const t = Date.parse('2026-12-17T20:00:00Z');
  const ev = (h, a) => ({ start: t, home: { name: h }, away: { name: a } });
  const it = (h, a, dt = 0) => ({ start: t + dt * 60000, home: h, away: a });
  const pair = (e, l) => matchEvent(e, l, { toleranceMin: 25 })?.item?.home || null;
  assert.equal(pair(ev('Estrella Roja', 'Trabzonspor'), [it('FK Crvena Zvezda', 'Trabzonspor')]), 'FK Crvena Zvezda');
  assert.equal(pair(ev('Nordsjaelland', 'KuPS'), [it('FC Nordsjælland', 'KuPS Kuopio')]), 'FC Nordsjælland');
  assert.equal(pair(ev('Lyon', 'Marsella'), [it('Olympique Lyonnais', 'Olympique Marseille')]), 'Olympique Lyonnais');
  assert.equal(pair(ev('Univ. Craiova', 'Copenhague'), [it('Universitatea Craiova', 'FC København')]), 'Universitatea Craiova');
  // Sin falsos: otro partido a la misma hora con un nombre parecido, o el equipo del otro lado.
  assert.equal(pair(ev('Inter', 'Napoli'), [it('Inter Miami', 'Orlando City')]), null);
  assert.equal(pair(ev('Real Madrid', 'Getafe'), [it('Barcelona', 'Real Madrid')]), null);
  assert.equal(pair(ev('Real Madrid', 'Getafe'), [it('Real Madrid', 'Barcelona', 120)]), null);
});
