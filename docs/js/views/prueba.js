// Pestaña "Prueba": apuestas de prueba, sin dinero. Cuotas de Betano que pagan
// más que lo justo según las otras casas (analysis/fairprice.js), en dos grupos
// que se miden por separado, y su seguimiento por día.
import { PRICE_GROUPS, PRICE_RULES, PRICE_TEST, REF_HOUSES, verdict } from '../analysis/fairprice.js';
import { totals } from '../history.js';
import { sportOf } from '../sports.js';
import { fmtDateTime, fmtDay, fmtTime, h, leagueKey, limaDateOf, limaToday } from '../util.js';
import { foldGroup, hitPct, leagueName, legLine, money } from './historial.js';

const whenOf = (ms) => (limaDateOf(ms) === limaToday() ? fmtTime(ms) : fmtDateTime(ms));
const p1 = (x) => `${(x * 100).toFixed(1)}%`;
const signed = (x) => `${x > 0 ? '+' : ''}${p1(x)}`;
const tone = (x) => (x > 0 ? 'pos' : x < 0 ? 'neg' : '');
const range = (g) => `${g.min.toFixed(2)}–${(g.id === 'aparte' ? g.max - 0.01 : g.max).toFixed(2)}`;
const edgeOf = (p) => p.p * p.odds - 1;
const HOUSES = Object.values(REF_HOUSES).join(', ').replace(/, ([^,]*)$/, ' y $1');

const count = (n, one) => `${n} ${n === 1 ? one : `${one}s`}`;

// "@ 1.62 Betano · justa 1.57 · +2.9% · 4 casas" y, ya jugado, " · cierre +1.8%"
function priceBits(p) {
  return h(
    'span',
    { class: 'note' },
    `@ ${p.odds.toFixed(2)} Betano · justa ${(1 / p.p).toFixed(2)} · `,
    h('span', { class: 'pos', title: 'Cuánto paga Betano por encima de lo justo' }, signed(edgeOf(p))),
    ` · ${p.houses} casas`,
    p.close ? ` · cierre ${signed(p.close.p * p.odds - 1)}` : null,
  );
}
const liveTag = (p) =>
  p.live
    ? h('span', { class: 'chip ok', title: 'La extensión leyó esta cuota en Betano al hacer el análisis' }, 'vista en Betano')
    : h('span', { class: 'chip', title: 'Cuota del comparador de Flashscore: no se comprobó en Betano' }, 'sin comprobar');

function byLeague(picks, events) {
  const groups = new Map();
  for (const p of picks) {
    const k = `${p.sport}#${leagueKey(events[p.eventId])}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  return [...groups].map(([k, xs]) => [k.slice(k.indexOf('#') + 1), xs]).sort((a, b) => sportOf(a[1][0].sport).name.localeCompare(sportOf(b[1][0].sport).name) || leagueName(a[0]).localeCompare(leagueName(b[0])));
}

// ---- Último análisis ----

function groupPanel(test, g) {
  const picks = test.picks.filter((p) => p.level === g.id);
  return h(
    'div',
    { class: 'panel' },
    h('h3', {}, `${g.name} (${range(g)}): ${count(picks.length, 'apuesta')}`),
    picks.length
      ? byLeague(picks, test.events).map(([lk, xs]) =>
          h(
            'div',
            { class: 'league-group' },
            h('div', { class: 'league-sub' }, `${sportOf(xs[0].sport).icon} ${leagueName(lk)}`),
            h('ul', { class: 'leg-list' }, xs.map((p) => h('li', { class: 'sel-item' }, h('span', {}, `${p.match} (${whenOf(p.start)}):`), h('b', {}, p.label), priceBits(p), liveTag(p)))),
          ),
        )
      : h('div', { class: 'note' }, 'Ninguna cuota de Betano en este rango pagaba lo suficiente.'),
  );
}

function currentPanel(app) {
  const test = app.state.priceTest;
  const head = [
    h('h2', {}, 'Prueba de precios'),
    h('p', {}, h('b', {}, 'Sin dinero. '), 'Mide si conviene apostar solo cuando Betano paga más que las otras casas.'),
    h(
      'p',
      { class: 'note' },
      `Compara Betano con ${HOUSES} (al menos ${PRICE_RULES.minHouses} de ellas) y elige, en cada partido, la cuota que más paga por encima de lo justo, desde ${Math.round(PRICE_RULES.minEdge * 100)}%. Fútbol, básquet, hockey y fútbol americano, con la fuente Automático. Se hace sola con cada análisis; mejor cerca de la hora de los partidos.`,
    ),
  ];
  if (!test) return h('div', { class: 'summary' }, ...head, h('div', { class: 'empty' }, 'Haz un análisis con partidos de la fuente Automático y aquí aparecen sus apuestas de prueba.'));
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'summary' },
      ...head,
      h(
        'div',
        { class: 'row' },
        h('span', { class: 'note' }, `${fmtDateTime(Date.parse(test.created))} · ${test.compared} de ${test.matches} partidos con cuotas de otras casas`),
        test.failed ? h('span', { class: 'chip warn' }, `${test.failed} sin respuesta del comparador`) : null,
        test.picks.length ? h('button', { class: 'btn small', onclick: () => app.copyPriceTest() }, 'Copiar') : null,
        test.saved ? h('span', { class: 'chip ok' }, 'Guardada en el seguimiento') : test.compared ? h('span', { class: 'chip warn' }, 'Sin guardar') : null,
      ),
    ),
    h('div', { class: 'sel-sections' }, PRICE_GROUPS.map((g) => groupPanel(test, g))),
  );
}

export function priceText(test) {
  const lines = ['Prueba de precios (sin dinero)'];
  for (const g of PRICE_GROUPS) {
    const picks = test.picks.filter((p) => p.level === g.id);
    if (!picks.length) continue;
    lines.push('', `${g.name} (${range(g)}):`);
    for (const p of picks) lines.push(`• ${p.match} (${whenOf(p.start)}): ${p.label} @ ${p.odds.toFixed(2)} Betano · justa ${(1 / p.p).toFixed(2)} · ${signed(edgeOf(p))}`);
  }
  return lines.join('\n');
}

// ---- Seguimiento ----

const STATE = {
  pocas: 'Muy pocas apuestas para decir algo.',
  dudoso: 'Aún no se puede decir si gana o pierde: el resultado cabe dentro del margen de error.',
  gana: 'Va ganando más de lo que explicaría la suerte.',
  pierde: 'Va perdiendo más de lo que explicaría la suerte.',
};
const line = (name, value, title) => h('tr', {}, h('td', { title: title || null }, name), h('td', { class: 'num' }, value));

function trackPanel(g, m) {
  const s = m?.price?.groups?.[g.id];
  const st = m?.byLevel?.[g.id];
  const v = verdict(s);
  const resolved = st ? st.won + st.lost : 0;
  return h(
    'div',
    { class: 'panel price-track' },
    h('h3', {}, `${g.name} (cuota ${range(g)})`),
    h(
      'div',
      { class: 'table-wrap' },
      h(
        'table',
        {},
        h(
          'tbody',
          {},
          line('Apuestas resueltas', `${resolved}${st?.pending ? ` (+${count(st.pending, 'pendiente')})` : ''}`),
          line('Acertó', resolved ? h('b', {}, p1(st.won / resolved)) : '–'),
          line('Necesitaba acertar', v ? p1(v.need) : '–', 'Acierto con el que ni se gana ni se pierde a esas cuotas'),
          line('Ganancia', resolved ? money(st.profit) : '–', '1 unidad por apuesta'),
          line('Rentabilidad', v ? h('span', { class: tone(v.roi) }, `${signed(v.roi)}${v.margin != null ? ` (±${(v.margin * 100).toFixed(1)})` : ''}`) : '–', 'Entre paréntesis, el margen de error'),
          line('Ventaja al elegirla', s?.picks ? signed(s.edge / s.picks) : '–', 'Cuánto pagaba Betano por encima de lo justo al hacer el análisis'),
          line('Ventaja al cierre', s?.closed ? h('span', { class: tone(s.close / s.closed) }, signed(s.close / s.closed)) : '–', 'La misma cuota comparada con lo justo justo antes del partido. Si sigue en positivo, el precio era bueno de verdad; se nota mucho antes que la ganancia.'),
        ),
      ),
    ),
    v ? h('p', { class: 'note' }, STATE[v.state], v.wanted && v.state === 'dudoso' && v.wanted > s.n ? ` Con unas ${v.wanted.toLocaleString('es-PE')} apuestas el margen bajaría a ±3.` : '') : null,
  );
}

function checkNote(price) {
  if (!price?.seen) return null;
  return h(
    'p',
    { class: 'note' },
    price.checked
      ? `De ${price.checked} cuotas buenas del comparador que se pudieron comprobar con la extensión, Betano pagaba lo suficiente en ${price.held} (${Math.round((price.held / price.checked) * 100)}%).`
      : 'Todavía no se comprobó ninguna cuota en Betano: hace falta analizar en la PC con la extensión.',
  );
}

function dayBody(app, date, day) {
  if (!day) return h('div', { class: 'note' }, 'No se encontró el detalle de este día.');
  const runs = day.analyses.filter((a) => a.method === PRICE_TEST);
  const events = Object.assign({}, ...runs.map((a) => a.events || {}));
  const picks = runs.flatMap((a) => a.picks).sort((a, b) => a.start - b.start);
  if (!picks.length) return h('div', { class: 'note' }, 'Ese día ninguna cuota de Betano pagaba lo suficiente.');
  return PRICE_GROUPS.map((g) => [g, picks.filter((p) => p.level === g.id)])
    .filter(([, xs]) => xs.length)
    .map(([g, xs]) =>
      foldGroup(
        app,
        `${date}|${PRICE_TEST}|${g.id}`,
        h('span', { class: 'lvl' }, g.name),
        xs,
        `lvl-${g.id}`,
        byLeague(xs, events).map(([lk, ys]) =>
          h(
            'div',
            { class: 'league-group' },
            h('div', { class: 'league-sub' }, `${sportOf(ys[0].sport).icon} ${leagueName(lk)}`, h('span', { class: 'note' }, ` · ${ys.length}`)),
            h('ul', { class: 'leg-list' }, ys.map((p) => legLine(p, [priceBits(p)]))),
          ),
        ),
      ),
    );
}

function historyList(app, index) {
  const dates = Object.keys(index.days || {}).filter((d) => index.days[d].methods?.[PRICE_TEST]).sort().reverse();
  if (!dates.length) return [h('div', { class: 'empty' }, 'Todavía no hay apuestas de prueba guardadas. Se guardan solas con cada análisis.')];
  return dates.map((date) => {
    const m = index.days[date].methods[PRICE_TEST];
    const open = app.state.openTestDays.has(date);
    const head = h(
      'button',
      { class: 'day-head', onclick: () => app.toggleTestDay(date) },
      h('span', { class: 'date' }, fmtDay(date)),
      h(
        'span',
        { class: 'day-lines' },
        PRICE_GROUPS.filter((g) => m.byLevel?.[g.id]).map((g) => {
          const s = m.byLevel[g.id];
          return h(
            'span',
            { class: 'day-line' },
            h('b', {}, g.name),
            h('span', { class: 'chip' }, count(s.n, 'apuesta')),
            s.won + s.lost ? h('span', { class: s.won >= s.lost ? 'chip ok' : 'chip err' }, `${s.won}/${s.won + s.lost} aciertos`, hitPct(s)) : null,
            s.pending ? h('span', { class: 'chip' }, count(s.pending, 'pendiente')) : null,
            s.staked ? money(s.profit) : null,
          );
        }),
        m.n ? null : h('span', { class: 'note' }, 'Sin cuotas que pagaran lo suficiente'),
      ),
    );
    const box = h('div', { class: 'day' }, head);
    if (open) box.append(h('div', { class: 'day-body' }, app.state.dayCache.has(date) ? dayBody(app, date, app.state.dayCache.get(date)) : h('div', { class: 'note' }, 'Cargando…')));
    return box;
  });
}

export function renderPrueba(root, app) {
  const index = app.state.index || { days: {} };
  const m = totals(index).methods[PRICE_TEST];
  root.replaceChildren(
    currentPanel(app),
    h(
      'div',
      { class: 'toolbar' },
      h('h3', {}, 'Seguimiento de la prueba'),
      h('button', { class: 'btn small', disabled: app.storage.mode === 'lectura', onclick: () => app.updateResults() }, 'Actualizar resultados'),
      h('button', { class: 'btn small ghost', onclick: () => app.reloadHistory() }, '↻'),
    ),
    h('div', { class: 'grid2' }, PRICE_GROUPS.map((g) => trackPanel(g, m))),
    ...[checkNote(m?.price)].filter(Boolean),
    ...historyList(app, index),
  );
}
