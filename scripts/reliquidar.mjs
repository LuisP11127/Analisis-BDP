// Vuelve a liquidar, con los datos de Flashscore, las apuestas ya resueltas que
// dependen de las incidencias del partido (penales, primer córner, minutos,
// primer/último gol, tarjetas). Sirve cuando se corrige la lectura de esos
// datos: el historial y el entrenamiento guardados quedan con el resultado real.
//
//   node scripts/reliquidar.mjs [--desde AAAA-MM-DD] [--guardar] [--cache archivo.json]
//
// Sin --guardar solo muestra lo que cambiaría.
import fs from 'node:fs';
import path from 'node:path';
import { getMatchFeeds } from '../extension/sources/flashscore.js';
import { decodeParts, parseMarketId } from '../docs/js/analysis/catalog.js';
import { comboOdds, comboStatus, evaluate } from '../docs/js/analysis/outcomes.js';
import { parseFsCorners, parseFsIncidents, parseFsStats, recordFromFlashscore } from '../docs/js/analysis/records.js';
import { daySummary } from '../docs/js/history.js';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : process.argv[i + 1];
};
const FROM = arg('--desde') || '2000-01-01';
const SAVE = process.argv.includes('--guardar');
const CACHE = arg('--cache');
const DATA = path.resolve('docs/data');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

// ¿El mercado usa incidencias (no solo el marcador o las estadísticas)?
const byEvents = (spec) =>
  Boolean(spec) && (['FIRST', 'LAST', 'RACE', 'FGT', 'COMEBACK'].includes(spec.t) || ['pens', 'pengoals', 'owngoals', 'reds', 'cards'].includes(spec.stat) || /^m\d/.test(spec.scope || ''));
function affected(x) {
  if (x.sport !== 'football' || !String(x.eventId).startsWith('fs:')) return false;
  const spec = parseMarketId(x.market);
  if (['AND', 'OR'].includes(spec?.t)) return decodeParts(String(x.sel).replace(/^!/, '')).some((p) => byEvents(p.spec));
  return byEvents(spec);
}

const dayFiles = fs
  .readdirSync(path.join(DATA, 'historial'))
  .filter((f) => /^\d{4}-\d\d-\d\d\.json$/.test(f) && f.slice(0, 10) >= FROM)
  .map((f) => ({ file: path.join(DATA, 'historial', f), day: readJson(path.join(DATA, 'historial', f)) }));
const rowFiles = fs
  .readdirSync(path.join(DATA, 'entrenamiento'))
  .filter((f) => f.slice(0, 7) >= FROM.slice(0, 7))
  .map((f) => ({ file: path.join(DATA, 'entrenamiento', f), data: readJson(path.join(DATA, 'entrenamiento', f)) }));

const settledLeg = (l) => l.status !== 'pending' && affected(l);
const settledRow = (r) => r.y != null && r.date >= FROM && affected(r);
const matches = new Map(); // id -> "Local vs Visita"
for (const { day } of dayFiles) for (const a of day.analyses) for (const [id, e] of Object.entries(a.events || {})) matches.set(id, [e.home, e.away]);
const ids = new Set();
for (const { day } of dayFiles) for (const a of day.analyses) for (const l of [...a.picks, ...(a.combos || []).flatMap((k) => k.legs)]) if (settledLeg(l)) ids.add(l.eventId);
for (const { data } of rowFiles) for (const r of data.rows) if (settledRow(r)) ids.add(r.eventId);

const cache = CACHE && fs.existsSync(CACHE) ? readJson(CACHE) : {};
const list = [...ids].filter((id) => !cache[id]);
let next = 0;
await Promise.all(
  Array.from({ length: 8 }, async () => {
    while (next < list.length) {
      const id = list[next++];
      const f = await getMatchFeeds({ fsId: id, kinds: ['st', 'sui', 'lc'] });
      if (f.sui != null) cache[id] = f;
    }
  }),
);
if (CACHE) fs.writeFileSync(CACHE, JSON.stringify(cache));

const records = new Map();
for (const id of ids) {
  const f = cache[id];
  if (!f?.sui) continue;
  const [home, away] = matches.get(id) || ['', ''];
  const rec = recordFromFlashscore({
    sport: 'football',
    state: 'finalizado',
    final: null,
    incidents: parseFsIncidents(f.sui, 'football'),
    stats: f.st ? parseFsStats(f.st, 'football') : null,
    corners: f.lc && home ? parseFsCorners(f.lc, home, away) : null,
  });
  if (rec.per?.length) records.set(id, rec);
}

// Resultado nuevo; sin los datos de esa apuesta queda nula (como en la página).
const fresh = (x) => (records.has(x.eventId) ? evaluate(x.market, x.sel, x.line, records.get(x.eventId)) || 'void' : null);
const changes = new Map();
const note = (where, x, from, to) => {
  const k = `${where} | ${x.market} ${x.sel} ${x.line ?? ''} | ${from} -> ${to}`;
  changes.set(k, (changes.get(k) || 0) + 1);
};
const Y = { won: 1, lost: 0, half_won: 0.75, half_lost: 0.25, void: -1 };

const index = readJson(path.join(DATA, 'historial/index.json'));
let days = 0;
for (const { file, day } of dayFiles) {
  let changed = false;
  for (const a of day.analyses) {
    const relegate = (l, where) => {
      if (!settledLeg(l)) return;
      const st = fresh(l);
      if (!st || st === l.status) return;
      note(where, l, l.status, st);
      l.status = st;
      if (st === 'void') l.noData = true;
      else delete l.noData;
      changed = true;
    };
    for (const p of a.picks) relegate(p, `pick ${a.method}`);
    for (const k of a.combos || []) {
      const before = JSON.stringify(k.legs.map((l) => l.status));
      for (const l of k.legs) relegate(l, 'combinada');
      if (JSON.stringify(k.legs.map((l) => l.status)) === before) continue;
      k.status = comboStatus(k);
      if (k.status !== 'pending') k.odds = comboOdds(k);
    }
  }
  if (!changed) continue;
  days++;
  index.days[day.date] = daySummary(day);
  if (SAVE) fs.writeFileSync(file, JSON.stringify(day));
}
let rows = 0;
for (const { file, data } of rowFiles) {
  let changed = false;
  for (const r of data.rows) {
    if (!settledRow(r)) continue;
    const st = fresh(r);
    if (!st || Y[st] === r.y) continue;
    note('entrenamiento', r, r.y, Y[st]);
    r.y = Y[st];
    rows++;
    changed = true;
  }
  if (changed && SAVE) fs.writeFileSync(file, JSON.stringify(data));
}
if (days && SAVE) fs.writeFileSync(path.join(DATA, 'historial/index.json'), JSON.stringify(index));
for (const [k, n] of [...changes].sort((a, b) => b[1] - a[1])) console.log(String(n).padStart(4), k);
console.log(`Partidos revisados: ${records.size} de ${ids.size} · días con cambios: ${days} · filas de entrenamiento corregidas: ${rows}${SAVE ? '' : ' (solo prueba: usa --guardar)'}`);
