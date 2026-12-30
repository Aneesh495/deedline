import { expect, it } from 'vitest';
import { CLASSIC_2025, HARBOR, apply, decisionSeats, isOver, legalSet, makeContext, makeHeader, newGame, stateHash } from '@deedline/engine';
import type { JournalEntry } from '@deedline/engine';
import { safeFallback } from '@deedline/agents';
import { prepareReplay } from '../src/game/replay.ts';

const ctx = makeContext(HARBOR, CLASSIC_2025);

function fixture() {
  const reveal = { seed: 'replay-browser-test', salt: 'salt' };
  const seats = [{ name: 'Ana' }, { name: 'Ben' }];
  const state = newGame(ctx, { seats, seed: reveal.seed, options: { turnCap: 20 } });
  const header = makeHeader(ctx, 'browser-test', seats, state.options, reveal.seed, reveal.salt);
  const entries: JournalEntry[] = [];
  function log(seat: number, a: JournalEntry['a']) {
    apply(ctx, state, seat, a);
    entries.push({ n: state.seq, seat, a, h: stateHash(state) });
  }
  while (!isOver(state)) {
    const seat = decisionSeats(state)[0]!;
    log(seat, safeFallback(legalSet(ctx, state, seat))!);
  }
  return { header, entries, reveal, board: HARBOR.id, rules: CLASSIC_2025.id };
}

it('seeks an audited replay from any command without changing cached state', () => {
  const data = fixture();
  const replay = prepareReplay(data);
  expect(replay.seek(Infinity).step).toBe(0);
  expect(replay.seek(1).state.seq).toBe(1);
  expect(replay.total).toBeGreaterThan(32);
  expect(stateHash(replay.seek(32).state)).toBe(data.entries[31]?.h);
  expect(stateHash(replay.seek(replay.total + 1).state)).toBe(data.entries.at(-1)?.h);
  expect(replay.seek(1).state.seq).toBe(1);
});

it('rejects tampered and truncated browser replays even with a valid seed commitment', () => {
  const data = fixture();
  const altered = data.entries.map((entry, n) => n === 0 ? { ...entry, h: 'f'.repeat(16) } : entry);
  expect(() => prepareReplay({ ...data, entries: altered })).toThrow(/state hash mismatch/);
  expect(() => prepareReplay({ ...data, entries: data.entries.slice(0, -1) })).toThrow(/before the game finishes/);
  expect(() => prepareReplay({ ...data, reveal: { ...data.reveal, seed: 'altered' } })).toThrow(/seed does not match/);
});

it('keeps the verified replay immutable when the caller changes its input journal', () => {
  const data = fixture();
  const replay = prepareReplay(data);
  const expected = stateHash(replay.seek(1).state);
  const total = replay.total;
  data.entries.splice(0, data.entries.length);
  expect(replay.total).toBe(total);
  expect(replay.seek(1).step).toBe(1);
  expect(stateHash(replay.seek(1).state)).toBe(expected);
});
