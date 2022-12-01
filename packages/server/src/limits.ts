// Token-bucket rate limiting. Each bucket refills continuously at `rate`
// tokens per second up to `burst`. Time is injected so tests are exact.

export class TokenBucket {
  private tokens: number;
  private last: number;
  private readonly rate: number;
  private readonly burst: number;
  private readonly now: () => number;

  constructor(rate: number, burst: number, now: () => number = () => Date.now()) {
    this.rate = rate;
    this.burst = burst;
    this.now = now;
    this.tokens = burst;
    this.last = now();
  }

  take(cost = 1): boolean {
    const t = this.now();
    this.tokens = Math.min(this.burst, this.tokens + ((t - this.last) / 1000) * this.rate);
    this.last = t;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

/** Buckets keyed by a string (an IP address), with a cap on tracked keys. */
export class KeyedLimiter {
  private buckets = new Map<string, TokenBucket>();
  private readonly rate: number;
  private readonly burst: number;
  private readonly maxKeys: number;
  private readonly now: () => number;

  constructor(rate: number, burst: number, maxKeys = 10_000, now: () => number = () => Date.now()) {
    this.rate = rate;
    this.burst = burst;
    this.maxKeys = maxKeys;
    this.now = now;
  }

  take(key: string, cost = 1): boolean {
    let b = this.buckets.get(key);
    if (!b) {
      if (this.buckets.size >= this.maxKeys) this.buckets.delete(this.buckets.keys().next().value!);
      b = new TokenBucket(this.rate, this.burst, this.now);
      this.buckets.set(key, b);
    }
    return b.take(cost);
  }
}
