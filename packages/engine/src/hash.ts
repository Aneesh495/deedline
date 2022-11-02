// Canonical serialization and non-cryptographic fingerprints.
//
// canonicalJson sorts object keys so that two structurally equal values
// always serialize to the same string. fingerprint64 is a 64-bit FNV-1a
// computed in two 32-bit halves; it detects accidental divergence between
// replays and snapshots. Tamper resistance for seed commitments uses SHA-256
// in the server and verifier, not this function.

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortValue);
  if (v !== null && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x === undefined) continue;
      out[k] = sortValue(x);
    }
    return out;
  }
  if (typeof v === 'number' && !Number.isFinite(v)) {
    throw new RangeError('canonicalJson: non-finite number');
  }
  return v;
}

/** 64-bit FNV-1a over UTF-16 code units, returned as 16 hex characters. */
export function fingerprint64(text: string): string {
  // offset basis 0xcbf29ce484222325 split into hi/lo, prime 0x100000001b3.
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < text.length; i++) {
    lo ^= text.charCodeAt(i);
    // (hi,lo) * 0x100000001b3 mod 2^64 = (hi,lo)*0x1b3 + (lo << 40)
    const loMul = lo * 0x1b3;
    const carry = Math.floor(loMul / 0x100000000);
    const newLo = loMul >>> 0;
    const newHi = (Math.imul(hi, 0x1b3) + carry + ((lo << 8) >>> 0)) >>> 0;
    hi = newHi;
    lo = newLo;
  }
  return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0');
}

export function hashValue(value: unknown): string {
  return fingerprint64(canonicalJson(value));
}
