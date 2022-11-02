// Test helpers: a seeded random driver and a scripted-state builder.
// The driver picks uniformly among enumerated legal commands, biased toward
// progress so games finish, and sometimes proposes a random legal trade.

import type { Action, EngineContext, GameEvent, GameState, Seat, TradeSide } from '../src/index.ts';
import {
  CLASSIC_2025,
  HARBOR,
  Rng,
  apply,
  checkInvariants,
  decisionSeats,
  enumerateActions,
  legalSet,
  makeContext,
  newGame,
  validate,
} from '../src/index.ts';

export const ctx: EngineContext = makeContext(HARBOR, CLASSIC_2025);

export function game(n = 4, seed = 'test', options = {}): GameState {
  return newGame(ctx, { seats: Array.from({ length: n }, (_, i) => ({ name: `P${i}` })), seed, options });
}

export function act(s: GameState, seat: Seat, a: Action, c: EngineContext = ctx): GameEvent[] {
  return apply(c, s, seat, a);
}

const PROGRESS = new Set(['rollOrder', 'roll', 'endTurn', 'buy', 'decline', 'pass', 'payDebt', 'bankrupt', 'payJailFine', 'useJailCard']);

export function randomTrade(c: EngineContext, s: GameState, seat: Seat, rng: Rng): Action | null {
  const others = s.players.filter((p) => !p.bankrupt && p.seat !== seat);
  if (!others.length) return null;
  const to = rng.pick(others).seat;
  const mine = c.b.properties.filter((i) => s.props[i]!.owner === seat);
  const theirs = c.b.properties.filter((i) => s.props[i]!.owner === to);
  const side = (list: number[], cash: number, cards: string[]): TradeSide => ({
    cash: rng.float() < 0.5 ? rng.int(Math.max(1, Math.min(cash, 300)) + 1) : 0,
    spaces: list.filter(() => rng.float() < 0.3),
    cards: cards.filter(() => rng.float() < 0.5),
  });
  const a: Action = {
    t: 'propose',
    to,
    give: side(mine, s.players[seat]!.cash, s.players[seat]!.cards),
    take: side(theirs, s.players[to]!.cash, s.players[to]!.cards),
  };
  return validate(c, s, seat, a) === null ? a : null;
}

export interface PlayResult {
  state: GameState;
  actions: { seat: Seat; a: Action }[];
  events: GameEvent[];
  invariantChecks: number;
}

/** Play one game with random legal commands, checking invariants after every step. */
export function playRandom(
  seed: string,
  n: number,
  opts: { c?: EngineContext; turnCap?: number; maxSteps?: number; trades?: boolean; check?: boolean; offTurn?: boolean } = {},
): PlayResult {
  const c = opts.c ?? ctx;
  const s = newGame(c, { seats: Array.from({ length: n }, (_, i) => ({ name: `P${i}` })), seed, options: { turnCap: opts.turnCap ?? 400 } });
  const rng = new Rng(`driver:${seed}`);
  const actions: { seat: Seat; a: Action }[] = [];
  const events: GameEvent[] = [];
  let checks = 0;
  const maxSteps = opts.maxSteps ?? 200_000;
  for (let step = 0; step < maxSteps && (s.status === 'order' || s.status === 'playing'); step++) {
    const pending = decisionSeats(s);
    let seat = pending[0]!;
    // Occasionally let a non-deciding seat manage or answer offers.
    if (opts.offTurn && rng.float() < 0.05) seat = rng.int(n);
    if (s.players[seat]!.bankrupt) seat = pending[0]!;
    const ls = legalSet(c, s, seat);
    let choices = enumerateActions(ls);
    if (opts.trades && ls.canPropose && rng.float() < 0.03) {
      const t = randomTrade(c, s, seat, rng);
      if (t) choices = [t];
    }
    if (!choices.length) {
      seat = pending[0]!;
      choices = enumerateActions(legalSet(c, s, seat));
    }
    const progress = choices.filter((a) => PROGRESS.has(a.t));
    const pool = progress.length && rng.float() < 0.85 ? progress : choices;
    // Prefer not to go bankrupt while other options exist.
    const nonBankrupt = pool.filter((a) => a.t !== 'bankrupt');
    const a = rng.pick(nonBankrupt.length && rng.float() < 0.9 ? nonBankrupt : pool);
    events.push(...apply(c, s, seat, a));
    actions.push({ seat, a });
    if (opts.check !== false) {
      const bad = checkInvariants(c, s);
      checks++;
      if (bad.length) throw new Error(`invariant failure after step ${step} (${seat} ${JSON.stringify(a)}): ${bad.join('; ')}`);
    }
  }
  return { state: s, actions, events, invariantChecks: checks };
}
