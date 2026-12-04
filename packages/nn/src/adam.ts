// Adam optimizer (Kingma and Ba) with decoupled weight decay and global
// gradient-norm clipping. Its moment buffers are part of the checkpoint so a
// resumed run continues the exact same update sequence.

import type { Mlp } from './mlp.ts';

export interface AdamConfig {
  lr: number;
  beta1: number;
  beta2: number;
  eps: number;
  weightDecay: number;
  clipNorm: number;
}

export const DEFAULT_ADAM: AdamConfig = { lr: 1e-3, beta1: 0.9, beta2: 0.999, eps: 1e-8, weightDecay: 1e-5, clipNorm: 5 };

export interface AdamState {
  t: number;
  m: Float32Array[];
  v: Float32Array[];
}

export class Adam {
  readonly cfg: AdamConfig;
  state: AdamState;
  private readonly net: Mlp;

  constructor(net: Mlp, cfg: Partial<AdamConfig> = {}) {
    this.cfg = { ...DEFAULT_ADAM, ...cfg };
    this.net = net;
    const ps = net.params();
    this.state = { t: 0, m: ps.map((x) => new Float32Array(x.p.length)), v: ps.map((x) => new Float32Array(x.p.length)) };
  }

  /** Returns the gradient norm before clipping. */
  step(lrScale = 1): number {
    const ps = this.net.params();
    let sq = 0;
    for (const { g } of ps) for (let i = 0; i < g.length; i++) sq += g[i]! * g[i]!;
    const norm = Math.sqrt(sq);
    if (!Number.isFinite(norm)) throw new RangeError('non-finite gradient norm');
    const clip = norm > this.cfg.clipNorm ? this.cfg.clipNorm / norm : 1;
    this.state.t += 1;
    const { beta1, beta2, eps, weightDecay } = this.cfg;
    const lr = this.cfg.lr * lrScale;
    const bc1 = 1 - Math.pow(beta1, this.state.t);
    const bc2 = 1 - Math.pow(beta2, this.state.t);
    ps.forEach(({ p, g }, k) => {
      const m = this.state.m[k]!;
      const v = this.state.v[k]!;
      for (let i = 0; i < p.length; i++) {
        const gi = g[i]! * clip;
        m[i] = beta1 * m[i]! + (1 - beta1) * gi;
        v[i] = beta2 * v[i]! + (1 - beta2) * gi * gi;
        const mh = m[i]! / bc1;
        const vh = v[i]! / bc2;
        p[i] = p[i]! - lr * (mh / (Math.sqrt(vh) + eps) + weightDecay * p[i]!);
      }
    });
    return norm;
  }
}
