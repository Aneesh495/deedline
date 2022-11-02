// Deterministic random source for dice and shuffles.
//
// The generator is xoshiro128** on four 32-bit words. All arithmetic uses
// Math.imul and unsigned shifts so results are identical on every JavaScript
// engine. State lives inside GameState.rng (private), so a snapshot plus the
// command journal reproduces every roll and shuffle exactly.

export type RngState = [number, number, number, number];

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/** Advance the state in place and return a uniformly distributed uint32. */
export function nextU32(s: RngState): number {
  const result = Math.imul(rotl(Math.imul(s[1], 5) >>> 0, 7), 9) >>> 0;
  const t = (s[1] << 9) >>> 0;
  s[2] = (s[2] ^ s[0]) >>> 0;
  s[3] = (s[3] ^ s[1]) >>> 0;
  s[1] = (s[1] ^ s[2]) >>> 0;
  s[0] = (s[0] ^ s[3]) >>> 0;
  s[2] = (s[2] ^ t) >>> 0;
  s[3] = rotl(s[3], 11);
  return result;
}

/**
 * Uniform integer in [0, n). Rejection sampling removes modulo bias, so a
 * die face has probability exactly 1/6 under an ideal generator.
 */
export function nextInt(s: RngState, n: number): number {
  if (!Number.isInteger(n) || n <= 0 || n > 0x100000000) {
    throw new RangeError(`nextInt bound must be an integer in [1, 2^32], got ${n}`);
  }
  const limit = Math.floor(0x100000000 / n) * n;
  for (; ;) {
    const r = nextU32(s);
    if (r < limit) return r % n;
  }
}

/** Uniform float in [0, 1) with 32 bits of resolution. */
export function nextFloat(s: RngState): number {
  return nextU32(s) / 0x100000000;
}

export function rollDie(s: RngState, sides = 6): number {
  return nextInt(s, sides) + 1;
}

/** Fisher-Yates shuffle in place. */
export function shuffleInPlace<T>(s: RngState, arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = nextInt(s, i + 1);
    const tmp = arr[i] as T;
    arr[i] = arr[j] as T;
    arr[j] = tmp;
  }
  return arr;
}

function splitmix32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x9e3779b9) >>> 0;
    let z = a;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/**
 * Derive a generator state from an arbitrary seed string. Four independent
 * FNV-1a style lanes absorb the UTF-16 code units, then splitmix32 spreads
 * each lane so that similar seeds ("g1", "g2") give unrelated streams.
 */
export function seedFromString(seed: string): RngState {
  const lanes = [0x811c9dc5, 0x01000193 ^ 0x5bd1e995, 0x2545f491, 0x9e3779b9];
  for (let i = 0; i < seed.length; i++) {
    const c = seed.charCodeAt(i);
    for (let l = 0; l < 4; l++) {
      let h = (lanes[l] as number) ^ (c + l * 0x3c6ef372);
      h = Math.imul(h, 0x01000193) >>> 0;
      h = (h ^ (h >>> 15)) >>> 0;
      lanes[l] = h;
    }
  }
  const out: number[] = [];
  for (let l = 0; l < 4; l++) {
    const mix = splitmix32(((lanes[l] as number) ^ (seed.length * 0x27d4eb2d)) >>> 0);
    mix();
    out.push(mix());
  }
  // xoshiro must not start from the all-zero state.
  if ((out[0]! | out[1]! | out[2]! | out[3]!) === 0) out[0] = 1;
  return [out[0] as number, out[1] as number, out[2] as number, out[3] as number];
}

/** A small standalone generator for agents, tools and tests. */
export class Rng {
  readonly s: RngState;
  constructor(seed: string | RngState) {
    this.s = typeof seed === 'string' ? seedFromString(seed) : [seed[0], seed[1], seed[2], seed[3]];
  }
  u32(): number {
    return nextU32(this.s);
  }
  int(n: number): number {
    return nextInt(this.s, n);
  }
  float(): number {
    return nextFloat(this.s);
  }
  pick<T>(arr: readonly T[]): T {
    if (arr.length === 0) throw new RangeError('pick from empty array');
    return arr[nextInt(this.s, arr.length)] as T;
  }
  shuffle<T>(arr: T[]): T[] {
    return shuffleInPlace(this.s, arr);
  }
  /** Standard normal via Box-Muller; uses two uniforms per call. */
  normal(): number {
    let u = 0;
    while (u === 0) u = this.float();
    const v = this.float();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  fork(label: string): Rng {
    const base = `${this.s.join(':')}/${label}`;
    return new Rng(base);
  }
}
