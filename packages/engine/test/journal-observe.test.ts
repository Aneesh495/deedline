// Journal, snapshot and projection behavior (G09/G10 groundwork).
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  CLASSIC_2025,
  HARBOR,
  Rng,
  SPECTATOR,
  canonicalJson,
  cloneState,
  eventsFor,
  makeSnapshot,
  observe,
  readSnapshot,
  restore,
  seedCommitment,
  sha256Hex,
  stateHash,
  verifyCommitment,
  makeHeader,
} from '../src/index.ts';
import { act, ctx, idx, own, playRandom, playing, rollWith } from './helpers.ts';

describe('sha256', () => {
  it('matches node:crypto on random text', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (t) => {
        expect(sha256Hex(t)).toBe(createHash('sha256').update(t, 'utf8').digest('hex'));
      }),
      { numRuns: 300 },
    );
    expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  });
});

describe('snapshots', () => {
  it('round-trip exactly and restore with a journal tail', () => {
    const r = playRandom('snap', 3, { turnCap: 200, trades: true });
    const mid = Math.floor(r.actions.length / 2);
    const replayed = playRandom('snap', 3, { turnCap: 200, trades: true, maxSteps: mid });
    const snap = makeSnapshot(replayed.state);
    const tail = r.actions.slice(mid).map((x, i) => ({ n: mid + i + 1, seat: x.seat, a: x.a }));
    const restored = restore(ctx, snap, tail);
    expect(stateHash(restored)).toBe(stateHash(r.state));
  });

  it('reject tampered, malformed and oversized input', () => {
    const s = playing(2);
    const snap = makeSnapshot(s);
    const tampered = snap.replace('"cash":1500', '"cash":9500');
    expect(() => readSnapshot(tampered)).toThrow(/hash mismatch/);
    expect(() => readSnapshot('{not json')).toThrow(/not valid JSON/);
    expect(() => readSnapshot('x'.repeat(4_000_001))).toThrow(/too large/);
    expect(() => readSnapshot(JSON.stringify({ schema: 'other' }))).toThrow(/schema/);
  });

  it('canonical json is independent of key order', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
  });
});

describe('seed commitment', () => {
  it('verifies the revealed seed and rejects a different one', () => {
    const h = makeHeader(ctx, 'g1', [{ name: 'a' }, { name: 'b' }], playing(2).options, 'seed-1', 'salt-1');
    expect(h.commitment).toBe(seedCommitment('seed-1', 'salt-1'));
    expect(verifyCommitment(h, 'seed-1', 'salt-1')).toBe(true);
    expect(verifyCommitment(h, 'seed-2', 'salt-1')).toBe(false);
  });
});

describe('projection', () => {
  it('hides the generator state and the order of unseen cards', () => {
    const s = playing(3);
    const o = observe(s, 0) as unknown as Record<string, unknown>;
    expect(o.rng).toBeUndefined();
    const text = JSON.stringify(o);
    expect(text).not.toContain(JSON.stringify(s.decks.fortune.queue));
    expect((o.decks as { fortune: { unseen: number; knownTail: string[] } }).fortune).toEqual({ size: 16, unseen: 16, knownTail: [] });
  });

  it('is invariant to the hidden future: same observation under a different deck order and generator', () => {
    const rng = new Rng('perm');
    for (let g = 0; g < 20; g++) {
      const r = playRandom(`inv-${g}`, 3, { turnCap: 60 + g * 5 });
      const s = r.state;
      const t = cloneState(s);
      for (const d of ['fortune', 'commons'] as const) {
        const q = t.decks[d];
        const hidden = rng.shuffle(q.queue.slice(0, q.unseen));
        q.queue = [...hidden, ...q.queue.slice(q.unseen)];
      }
      t.rng = [rng.u32() | 1, rng.u32(), rng.u32(), rng.u32()];
      for (const viewer of [0, 1, 2, SPECTATOR]) {
        expect(canonicalJson(observe(t, viewer))).toBe(canonicalJson(observe(s, viewer)));
      }
    }
  });

  it('shows offers only to their two parties and seals shortage counts', () => {
    const s = playing(3);
    own(s, 0, ['kelp-row']);
    act(s, 0, { t: 'propose', to: 1, give: { cash: 0, spaces: [idx('kelp-row')], cards: [] }, take: { cash: 70, spaces: [], cards: [] } });
    expect(observe(s, 0).offers.length).toBe(1);
    expect(observe(s, 1).offers.length).toBe(1);
    expect(observe(s, 2).offers.length).toBe(0);
    expect(observe(s, SPECTATOR).offers.length).toBe(0);
    const ev = [{ e: 'offer' as const, id: 1, from: 0, to: 1 }];
    expect(eventsFor(ev, 2)).toEqual([]);
    expect(eventsFor(ev, 1)).toEqual(ev);
  });

  it('cards returned to the bottom become public knowledge in order', () => {
    const s = playing(2);
    s.players[0]!.pos = 4;
    const top = s.decks.fortune.queue[0]!;
    rollWith(s, [1, 2]);
    const o = observe(s, 1);
    if (top !== 'F09') expect(o.decks.fortune.knownTail).toEqual([top]);
    expect(o.decks.fortune.unseen).toBe(15);
  });
});

describe('journal header', () => {
  it('pins rules and board identity', () => {
    const h = makeHeader(ctx, 'g', [{ name: 'a' }, { name: 'b' }], playing(2).options, 's', 't');
    expect(h.rules).toEqual({ id: CLASSIC_2025.id, version: CLASSIC_2025.version });
    expect(h.board.id).toBe(HARBOR.id);
    expect(h.board.hash).toBe(ctx.b.hash);
  });
});
