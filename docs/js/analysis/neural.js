// Red neuronal que aprende de los errores del análisis estadístico.
//
// No predice desde cero: toma la probabilidad del análisis estadístico y le
// suma una corrección (en escala logit) que calcula una red pequeña
// (entrada -> 10 neuronas tanh -> 1). Al inicio la escala es 0, así que sin
// entrenar da exactamente lo mismo que el análisis estadístico. Cada vez que se
// actualizan los resultados se reentrena con selecciones ya resueltas,
// ponderadas por partido y validadas en los partidos más recientes.
import { clamp, groupBy, logit, rng, sigmoid } from '../util.js';
import { FEATURE_VERSION } from './features.js';

// Resultado real de una fila: 1 ganó, 0 perdió, 0.75 / 0.25 medias apuestas.
// Ojo: null >= 0 es verdadero en JavaScript; las pendientes (null) no cuentan.
export const isResult = (y) => typeof y === 'number' && y >= 0 && y <= 1;

export const MIN_SAMPLES = 200; // resultados mínimos para empezar a corregir
// Fórmula del análisis estadístico con la que se guardó cada fila. La red solo
// aprende de filas con la fórmula actual: las anteriores tienen otra escala de
// probabilidad y la red corregiría dos veces. Con la fórmula nueva se espera a
// tener MIN_NEW_ROWS resultados antes de reentrenar.
export const BLEND_VERSION = 2; // 2: mezcla modelo-mercado acotada (blend monótono)
export const MIN_NEW_ROWS = 3000;
const MIN_GAIN = 0.0015; // mejora mínima relativa en validación (~0.15 % de log-loss)
const MAX_PER_EVENT = 15; // evita que un partido con 60 mercados monopolice la ventana
const MAX_ROWS = 30000; // cubre ~2.000+ partidos completos (~35-45 días)

const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

function bce(p, y) {
  const q = Math.min(1 - 1e-7, Math.max(1e-7, p));
  return -(y * Math.log(q) + (1 - y) * Math.log(1 - q));
}

export class Corrector {
  constructor({ inputs, hidden = 10, seed = 7 } = {}) {
    this.inputs = inputs;
    this.hidden = hidden;
    this.seed = seed;
    this.reset();
    this.mean = new Array(inputs).fill(0);
    this.std = new Array(inputs).fill(1);
    this.scale = 0;
    this.trained = false;
    this.meta = {};
  }

  reset() {
    const r = rng(this.seed);
    const randn = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
    this.W1 = Array.from({ length: this.hidden }, () => Array.from({ length: this.inputs }, () => randn() / Math.sqrt(this.inputs)));
    this.b1 = Array.from({ length: this.hidden }, (_, j) => (j % 2 ? 1 : -1) * 0.08);
    // Pesos de salida pequeños y distintos entre sí: rompe la simetría entre neuronas ocultas.
    // Mientras this.trained === false o this.scale === 0, predict() devuelve pBase exacto.
    this.W2 = Array.from({ length: this.hidden }, () => (r() - 0.5) * 0.04);
    this.b2 = 0;
  }

  norm(x) {
    return x.map((v, i) => clamp((v - this.mean[i]) / this.std[i], -5, 5));
  }

  forward(xn) {
    const h = this.W1.map((w, j) => Math.tanh(dot(w, xn) + this.b1[j]));
    return { h, out: dot(this.W2, h) + this.b2 };
  }

  correction(x) {
    if (!this.trained || !this.scale || !x || x.length !== this.inputs) return 0;
    return clamp(this.scale * this.forward(this.norm(x)).out, -1.2, 1.2);
  }

  predict(x, pBase) {
    const c = this.correction(x);
    return c === 0 ? pBase : sigmoid(logit(pBase) + c);
  }

  // Pérdida media ponderada (log loss) con la corrección multiplicada por `scale`.
  loss(rows, scale = 1) {
    let s = 0;
    let wSum = 0;
    for (const r of rows) {
      const w = r.w ?? 1;
      s += w * bce(sigmoid(r.b + scale * this.forward(r.xn).out), r.y);
      wSum += w;
    }
    return wSum ? s / wSum : 0;
  }

  // Descenso de gradiente (Adam) ponderado por partido.
  fit(rows, { epochs, lr, l2, val = null, patience = 30 }) {
    const H = this.hidden;
    const I = this.inputs;
    let wTot = 0;
    let meanOut0 = 0;
    for (const r of rows) {
      const w = r.w ?? 1;
      wTot += w;
      meanOut0 += w * this.forward(r.xn).out;
    }
    if (wTot > 0) this.b2 -= meanOut0 / wTot; // salida media inicial = 0

    const state = { mW1: this.W1.map((r) => r.map(() => 0)), vW1: this.W1.map((r) => r.map(() => 0)), mb1: new Array(H).fill(0), vb1: new Array(H).fill(0), mW2: new Array(H).fill(0), vW2: new Array(H).fill(0), mb2: 0, vb2: 0 };
    const b1 = 0.9;
    const b2 = 0.999;
    const eps = 1e-8;
    const snapshot = () => ({ W1: this.W1.map((r) => r.slice()), b1: this.b1.slice(), W2: this.W2.slice(), b2: this.b2 });
    let best = val ? { loss: this.loss(val, 1), params: snapshot(), epoch: 0 } : null;
    let epoch = 0;
    for (epoch = 1; epoch <= epochs; epoch++) {
      const gW1 = this.W1.map((r) => r.map(() => 0));
      const gb1 = new Array(H).fill(0);
      const gW2 = new Array(H).fill(0);
      let gb2 = 0;
      for (const r of rows) {
        const { h, out } = this.forward(r.xn);
        const dz = ((r.w ?? 1) * (sigmoid(r.b + out) - r.y)) / wTot;
        gb2 += dz;
        for (let j = 0; j < H; j++) {
          gW2[j] += dz * h[j];
          const dpre = dz * this.W2[j] * (1 - h[j] * h[j]);
          if (dpre === 0) continue;
          gb1[j] += dpre;
          const row = gW1[j];
          for (let k = 0; k < I; k++) row[k] += dpre * r.xn[k];
        }
      }
      const t = epoch;
      const step = (param, grad, m, v) => {
        const mm = b1 * m + (1 - b1) * grad;
        const vv = b2 * v + (1 - b2) * grad * grad;
        const upd = (lr * (mm / (1 - b1 ** t))) / (Math.sqrt(vv / (1 - b2 ** t)) + eps);
        return [param - upd, mm, vv];
      };
      for (let j = 0; j < H; j++) {
        for (let k = 0; k < I; k++) {
          const g = gW1[j][k] + 2 * l2 * this.W1[j][k];
          [this.W1[j][k], state.mW1[j][k], state.vW1[j][k]] = step(this.W1[j][k], g, state.mW1[j][k], state.vW1[j][k]);
        }
        [this.b1[j], state.mb1[j], state.vb1[j]] = step(this.b1[j], gb1[j], state.mb1[j], state.vb1[j]);
        [this.W2[j], state.mW2[j], state.vW2[j]] = step(this.W2[j], gW2[j] + 2 * l2 * this.W2[j], state.mW2[j], state.vW2[j]);
      }
      [this.b2, state.mb2, state.vb2] = step(this.b2, gb2, state.mb2, state.vb2);
      if (val) {
        const l = this.loss(val, 1);
        if (l < best.loss - 1e-6) best = { loss: l, params: snapshot(), epoch };
        else if (epoch - best.epoch > patience) break;
      }
    }
    if (best) Object.assign(this, best.params);
    return best ? best.epoch : epoch - 1;
  }

  // rows: [{ x, pBase, y (0/1), start, eventId? }]. Devuelve métricas del entrenamiento.
  train(rows, { epochs = 180, lr = 0.01, l2 = 0.005, valFraction = 0.2 } = {}) {
    const valid = rows.filter((r) => isResult(r.y) && r.x?.length === this.inputs && r.pBase > 0 && r.pBase < 1);
    if (valid.length < MIN_SAMPLES) {
      this.trained = false;
      this.scale = 0;
      this.meta = { trainedAt: new Date().toISOString(), samples: valid.length, reason: `Faltan resultados: ${valid.length} de ${MIN_SAMPLES}` };
      return this.meta;
    }

    // Balanceo por partido: si hay eventId, cada partido aporta peso total 1 y hasta MAX_PER_EVENT filas.
    let loose = 0; // filas sin partido: cada una es su propio grupo
    const groups = groupBy(valid, (r) => (r.eventId != null ? `e:${r.eventId}` : `r:${loose++}`));
    const balanced = [];
    for (const [gid, list] of groups) {
      const sub = list.length > MAX_PER_EVENT ? spreadSample(list, MAX_PER_EVENT) : list;
      const w = 1 / sub.length;
      for (const r of sub) balanced.push({ ...r, _gid: gid, _w: w });
    }
    balanced.sort((a, b) => (a.start || 0) - (b.start || 0));
    const data = balanced.slice(-MAX_ROWS);

    // 1) Validación cronológica agrupada por partido (sin mezclar mercados del mismo partido).
    const groupOrder = [...new Set(data.map((r) => r._gid))];
    const nValGroups = Math.max(1, Math.min(groupOrder.length - 1, Math.round(groupOrder.length * valFraction)));
    const valGroups = new Set(groupOrder.slice(-nValGroups));
    const rawTrain = data.filter((r) => !valGroups.has(r._gid));
    const rawVal = data.filter((r) => valGroups.has(r._gid));

    // Normalización calculada solo en train, con piso 0.10 en std para que variables
    // escasas (tenis, votos, lesiones) nunca se multipliquen ×1000.
    this.mean = new Array(this.inputs).fill(0);
    this.std = new Array(this.inputs).fill(0);
    for (const r of rawTrain) r.x.forEach((v, i) => (this.mean[i] += v / rawTrain.length));
    for (const r of rawTrain) r.x.forEach((v, i) => (this.std[i] += (v - this.mean[i]) ** 2 / rawTrain.length));
    this.std = this.std.map((v) => Math.max(Math.sqrt(v), 0.1));
    const prep = (r) => ({ xn: this.norm(r.x), b: logit(r.pBase), y: r.y, w: r._w });

    const trainSet = rawTrain.map(prep);
    const valSet = rawVal.map(prep);
    this.reset();
    const bestEpoch = Math.max(5, this.fit(trainSet, { epochs, lr, l2, val: valSet }));
    const baseLoss = this.loss(valSet, 0);
    let bestScale = 0;
    let bestLoss = baseLoss;
    for (const s of [0.15, 0.3, 0.5, 0.75, 1]) {
      const l = this.loss(valSet, s);
      if (l < bestLoss - 1e-6) [bestScale, bestLoss] = [s, l];
    }
    if (bestLoss > baseLoss * (1 - MIN_GAIN)) [bestScale, bestLoss] = [0, baseLoss]; // mejora insuficiente
    const metrics = {
      baseLoss,
      nnLoss: bestLoss,
      baseAccuracy: accuracy(valSet, (r) => sigmoid(r.b)),
      nnAccuracy: accuracy(valSet, (r) => sigmoid(r.b + bestScale * this.forward(r.xn).out)),
      validation: valSet.length,
    };

    // 2) Modelo final con todos los datos (recalculando media/std sobre el conjunto completo).
    if (bestScale > 0) {
      this.mean.fill(0);
      this.std.fill(0);
      for (const r of data) r.x.forEach((v, i) => (this.mean[i] += v / data.length));
      for (const r of data) r.x.forEach((v, i) => (this.std[i] += (v - this.mean[i]) ** 2 / data.length));
      this.std = this.std.map((v) => Math.max(Math.sqrt(v), 0.1));
      this.reset();
      this.fit(data.map(prep), { epochs: bestEpoch, lr, l2 });
    }
    this.scale = bestScale;
    this.trained = bestScale > 0;
    this.meta = { trainedAt: new Date().toISOString(), samples: data.length, totalSamples: valid.length, epochs: bestEpoch, scale: bestScale, ...roundAll(metrics) };
    return this.meta;
  }

  toJSON() {
    const r = (v) => Math.round(v * 1e5) / 1e5;
    return {
      version: 1,
      featureVersion: FEATURE_VERSION,
      inputs: this.inputs,
      hidden: this.hidden,
      W1: this.W1.map((row) => row.map(r)),
      b1: this.b1.map(r),
      W2: this.W2.map(r),
      b2: r(this.b2),
      mean: this.mean.map(r),
      std: this.std.map(r),
      scale: this.scale,
      trained: this.trained,
      meta: this.meta,
    };
  }

  static fromJSON(o) {
    const net = new Corrector({ inputs: o.inputs, hidden: o.hidden });
    Object.assign(net, { W1: o.W1, b1: o.b1, W2: o.W2, b2: o.b2, mean: o.mean, std: o.std, scale: o.scale, trained: o.trained, meta: o.meta || {} });
    if (o.featureVersion !== FEATURE_VERSION) net.trained = false; // variables distintas: no aplicar
    return net;
  }
}

// Muestra repartida de un partido: ordena por mercado y probabilidad y toma
// filas a intervalos regulares, así entran todos los tipos de mercado (no solo
// los primeros, que suelen ser resultado y totales). Determinista.
export function spreadSample(list, n) {
  const sorted = list.slice().sort((a, b) => String(a.market ?? '').localeCompare(String(b.market ?? '')) || (a.pBase ?? 0) - (b.pBase ?? 0));
  const step = sorted.length / n;
  return Array.from({ length: n }, (_, i) => sorted[Math.floor(i * step + step / 2)]);
}

function accuracy(rows, prob) {
  if (!rows.length) return null;
  // Las medias apuestas (0.75 / 0.25) cuentan como acierto si están del lado >= 0.5.
  return rows.filter((r) => (prob(r) >= 0.5) === (r.y >= 0.5)).length / rows.length;
}

function roundAll(o) {
  return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * 1e4) / 1e4 : v]));
}
