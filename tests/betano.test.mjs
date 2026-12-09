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
});
