// Multilayer perceptron with explicit forward and backward passes.
//
// Layout: weights are row-major [out][in] Float32Arrays. A batch is a
// row-major [batch][features] Float32Array. All arithmetic is float32
// storage with float64 accumulation inside dot products, which keeps
// results stable across batch sizes for the small widths used here.

import { Rng } from '@deedline/engine';

export type Activation = 'relu' | 'tanh' | 'linear';

export interface DenseLayer {
  inDim: number;
  outDim: number;
  act: Activation;
  w: Float32Array;
  b: Float32Array;
  gw: Float32Array;
  gb: Float32Array;
}

export interface MlpSpec {
  inputs: number;
  hidden: number[];
  outputs: number;
  hiddenAct: Activation;
}

export class Mlp {
  readonly spec: MlpSpec;
  readonly layers: DenseLayer[];
  // Scratch buffers for single-sample inference, sized to the widest layer.
  private readonly bufA: Float64Array;
  private readonly bufB: Float64Array;
  // Cached activations from the last batched forward pass, used by backward.
  private cacheIn: Float32Array[] = [];
  private cacheOut: Float32Array[] = [];
  private cacheBatch = 0;

  constructor(spec: MlpSpec, seed: string) {
    if (spec.inputs < 1 || spec.outputs < 1) throw new RangeError('mlp needs at least one input and output');
    this.spec = { ...spec, hidden: spec.hidden.slice() };
    const dims = [spec.inputs, ...spec.hidden, spec.outputs];
    const rng = new Rng(`mlp-init:${seed}`);
    this.layers = [];
    for (let l = 0; l < dims.length - 1; l++) {
      const inDim = dims[l]!;
      const outDim = dims[l + 1]!;
      const act: Activation = l === dims.length - 2 ? 'linear' : spec.hiddenAct;
      const w = new Float32Array(inDim * outDim);
      // He initialization for relu, Xavier for tanh and the output layer.
      const scale = act === 'relu' ? Math.sqrt(2 / inDim) : Math.sqrt(1 / inDim);
      for (let i = 0; i < w.length; i++) w[i] = rng.normal() * scale;
      this.layers.push({ inDim, outDim, act, w, b: new Float32Array(outDim), gw: new Float32Array(w.length), gb: new Float32Array(outDim) });
    }
    const widest = Math.max(...dims);
    this.bufA = new Float64Array(widest);
    this.bufB = new Float64Array(widest);
  }

  paramCount(): number {
    return this.layers.reduce((n, l) => n + l.w.length + l.b.length, 0);
  }

  /** Single-sample forward pass into `out` without allocation. */
  predictInto(x: ArrayLike<number>, out: Float64Array): void {
    if (x.length !== this.spec.inputs) throw new RangeError(`expected ${this.spec.inputs} inputs, got ${x.length}`);
    let src = this.bufA;
    let dst = this.bufB;
    for (let i = 0; i < x.length; i++) src[i] = x[i]!;
    for (const L of this.layers) {
      const { inDim, outDim, w, b, act } = L;
      for (let o = 0; o < outDim; o++) {
        let acc = b[o]!;
        const row = o * inDim;
        for (let i = 0; i < inDim; i++) acc += w[row + i]! * src[i]!;
        dst[o] = act === 'relu' ? (acc > 0 ? acc : 0) : act === 'tanh' ? Math.tanh(acc) : acc;
      }
      const t = src;
      src = dst;
      dst = t;
    }
    for (let o = 0; o < this.spec.outputs; o++) out[o] = src[o]!;
  }

  predict(x: ArrayLike<number>): Float64Array {
    const out = new Float64Array(this.spec.outputs);
    this.predictInto(x, out);
    return out;
  }

  /** Batched forward pass that caches activations for backward(). */
  forward(x: Float32Array, batch: number): Float32Array {
    if (x.length !== batch * this.spec.inputs) throw new RangeError('batch shape mismatch');
    this.cacheIn = [];
    this.cacheOut = [];
    this.cacheBatch = batch;
    let cur = x;
    for (const L of this.layers) {
      const { inDim, outDim, w, b, act } = L;
      const next = new Float32Array(batch * outDim);
      for (let n = 0; n < batch; n++) {
        const xo = n * inDim;
        const yo = n * outDim;
        for (let o = 0; o < outDim; o++) {
          let acc = b[o]!;
          const row = o * inDim;
          for (let i = 0; i < inDim; i++) acc += w[row + i]! * cur[xo + i]!;
          next[yo + o] = act === 'relu' ? (acc > 0 ? acc : 0) : act === 'tanh' ? Math.tanh(acc) : acc;
        }
      }
      this.cacheIn.push(cur);
      this.cacheOut.push(next);
      cur = next;
    }
    return cur;
  }

  zeroGrad(): void {
    for (const L of this.layers) {
      L.gw.fill(0);
      L.gb.fill(0);
    }
  }

  /**
   * Accumulate parameter gradients given dLoss/dOutput for the cached batch.
   * Gradients are summed over the batch; callers scale the loss by 1/batch.
   */
  backward(dOut: Float32Array): void {
    const batch = this.cacheBatch;
    let grad = dOut;
    for (let l = this.layers.length - 1; l >= 0; l--) {
      const L = this.layers[l]!;
      const { inDim, outDim, w, act } = L;
      const xin = this.cacheIn[l]!;
      const yout = this.cacheOut[l]!;
      const dx = new Float32Array(batch * inDim);
      for (let n = 0; n < batch; n++) {
        const xo = n * inDim;
        const yo = n * outDim;
        for (let o = 0; o < outDim; o++) {
          let g = grad[yo + o]!;
          const y = yout[yo + o]!;
          if (act === 'relu') g = y > 0 ? g : 0;
          else if (act === 'tanh') g = g * (1 - y * y);
          if (g === 0) continue;
          L.gb[o]! += g;
          const row = o * inDim;
          for (let i = 0; i < inDim; i++) {
            L.gw[row + i]! += g * xin[xo + i]!;
            dx[xo + i]! += g * w[row + i]!;
          }
        }
      }
      grad = dx;
    }
  }

  /** Flat views over parameters and gradients, in a fixed order. */
  params(): { p: Float32Array; g: Float32Array }[] {
    const out: { p: Float32Array; g: Float32Array }[] = [];
    for (const L of this.layers) {
      out.push({ p: L.w, g: L.gw }, { p: L.b, g: L.gb });
    }
    return out;
  }

  copyFrom(other: Mlp): void {
    if (other.layers.length !== this.layers.length) throw new RangeError('architecture mismatch');
    this.layers.forEach((L, i) => {
      const O = other.layers[i]!;
      if (O.w.length !== L.w.length) throw new RangeError('architecture mismatch');
      L.w.set(O.w);
      L.b.set(O.b);
    });
  }
}

/**
 * Softmax over the entries where mask[k] = 1, cross-entropy against the
 * target distribution, and its gradient with respect to the logits. Entries
 * outside the mask get probability 0 and gradient 0. Returns the summed loss.
 */
export function maskedSoftmaxXent(
  logits: Float32Array,
  targets: Float32Array,
  mask: Float32Array,
  batch: number,
  k: number,
  dLogits: Float32Array,
): number {
  let loss = 0;
  for (let n = 0; n < batch; n++) {
    const o = n * k;
    let max = -Infinity;
    for (let j = 0; j < k; j++) if (mask[o + j]! > 0 && logits[o + j]! > max) max = logits[o + j]!;
    let z = 0;
    for (let j = 0; j < k; j++) if (mask[o + j]! > 0) z += Math.exp(logits[o + j]! - max);
    for (let j = 0; j < k; j++) {
      if (mask[o + j]! <= 0) {
        dLogits[o + j] = 0;
        continue;
      }
      const p = Math.exp(logits[o + j]! - max) / z;
      const t = targets[o + j]!;
      if (t > 0) loss -= t * Math.log(Math.max(p, 1e-12));
      dLogits[o + j] = (p - t) / batch;
    }
  }
  return loss / batch;
}

export function softmaxMasked(logits: ArrayLike<number>, mask: ArrayLike<number>): number[] {
  let max = -Infinity;
  for (let j = 0; j < logits.length; j++) if (mask[j]! > 0 && logits[j]! > max) max = logits[j]!;
  const out = new Array<number>(logits.length).fill(0);
  let z = 0;
  for (let j = 0; j < logits.length; j++) {
    if (mask[j]! > 0) {
      out[j] = Math.exp(logits[j]! - max);
      z += out[j]!;
    }
  }
  for (let j = 0; j < logits.length; j++) out[j] = out[j]! / z;
  return out;
}
