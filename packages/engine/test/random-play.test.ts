import { describe, expect, it } from 'vitest';
import { MERIDIAN, CLASSIC_2025, VARIANT_TRANSFER_FEE, HARBOR, makeContext, replayJournal, stateHash } from '../src/index.ts';
import type { JournalEntry, JournalHeader } from '../src/index.ts';
import { playRandom } from './helpers.ts';

describe('random legal play', () => {
  it('keeps every invariant across many seeded games and seat counts', () => {
    // Random players rarely finish a game (they sell and mortgage at random),
    // so the check is that bankruptcies, the hardest path, are exercised.
    let eliminations = 0;
    for (let g = 0; g < 24; g++) {
      const n = 2 + (g % 5);
      const r = playRandom(`rp-${g}`, n, { trades: true, offTurn: true, turnCap: 1500 });
      expect(['finished', 'capped']).toContain(r.state.status);
      eliminations += r.state.eliminated.length;
      expect(r.invariantChecks).toBe(r.actions.length);
    }
    expect(eliminations).toBeGreaterThan(3);
  });

  it('works on the alternative economy board and the transfer-fee variant', () => {
    for (const [board, rules] of [
      [MERIDIAN, CLASSIC_2025],
      [HARBOR, VARIANT_TRANSFER_FEE],
    ] as const) {
      const c = makeContext(board, rules);
      for (let g = 0; g < 6; g++) {
        const r = playRandom(`alt-${board.id}-${rules.id}-${g}`, 3 + (g % 3), { c, trades: true });
        expect(['finished', 'capped']).toContain(r.state.status);
      }
    }
  });

  it('replays to the identical final state from seed and commands', () => {
    const seed = 'replay-check';
    const r = playRandom(seed, 4, { trades: true, turnCap: 300 });
    const header: JournalHeader = {
      schema: 'deedline.journal/1',
      gameId: 'g',
      engineVersion: '1.0.0',
      rules: { id: CLASSIC_2025.id, version: CLASSIC_2025.version },
      board: { id: HARBOR.id, version: HARBOR.version, hash: makeContext(HARBOR, CLASSIC_2025).b.hash },
      seats: r.state.players.map((p) => ({ name: p.name })),
      options: r.state.options,
      commitment: 'x',
    };
    const entries: JournalEntry[] = r.actions.map((x, i) => ({ n: i + 1, seat: x.seat, a: x.a }));
    const s2 = replayJournal(HARBOR, CLASSIC_2025, header, seed, entries);
    expect(stateHash(s2)).toBe(stateHash(r.state));
  });
});
