// Statistics for game outcomes.
//
// Win rates use attempted games as the denominator: a capped (censored)
// game is counted as "not a win" for everyone, never dropped. Confidence
// intervals are Wilson score intervals for simple proportions and
// percentile bootstrap intervals that resample whole clusters (seed groups)
// when games share structure, such as seat rotations of the same seed.

import { Rng } from '@deedline/engine';

export function wilson(k: number, n: number, z = 1.959964): { p: number; lo: number; hi: number } {
  if (n === 0) return { p: NaN, lo: NaN, hi: NaN };
  const p = k / n;
  const den = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / den;
  return { p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

export interface ClusterUnit {
  cluster: string;
  /** Numerator and denominator contributed by this unit. */
  num: number;
  den: number;
}

/** Percentile bootstrap of a ratio estimator, resampling clusters with replacement. */
export function clusterBootstrap(units: ClusterUnit[], reps: number, seed: string, alpha = 0.05): { est: number; lo: number; hi: number; clusters: number } {
  const byCluster = new Map<string, { num: number; den: number }>();
  for (const u of units) {
    const c = byCluster.get(u.cluster) ?? { num: 0, den: 0 };
    c.num += u.num;
    c.den += u.den;
    byCluster.set(u.cluster, c);
  }
  // Seeded draws index this array. Canonical cluster IDs make the same
  // outcomes yield the same draw sequence regardless of worker/row arrival.
  const cl = [...byCluster.keys()].sort().map((id) => byCluster.get(id)!);
  const tot = cl.reduce((a, c) => ({ num: a.num + c.num, den: a.den + c.den }), { num: 0, den: 0 });
  const est = tot.den ? tot.num / tot.den : NaN;
  if (cl.length < 2) return { est, lo: NaN, hi: NaN, clusters: cl.length };
  const rng = new Rng(`boot:${seed}`);
  const stats: number[] = [];
  for (let r = 0; r < reps; r++) {
    let num = 0;
    let den = 0;
    for (let i = 0; i < cl.length; i++) {
      const c = cl[rng.int(cl.length)]!;
      num += c.num;
      den += c.den;
    }
    stats.push(den ? num / den : 0);
  }
  stats.sort((a, b) => a - b);
  const q = (p: number) => stats[Math.min(stats.length - 1, Math.max(0, Math.floor(p * (stats.length - 1))))]!;
  return { est, lo: q(alpha / 2), hi: q(1 - alpha / 2), clusters: cl.length };
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN;
}

export function quantile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = xs.slice().sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return s[lo]! + (s[hi]! - s[lo]!) * (i - lo);
}

export function stddev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, x) => a + (x - m) * (x - m), 0) / (xs.length - 1));
}
