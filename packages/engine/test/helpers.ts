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
  rollDie,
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

/**
 * Load the dice: replace the private generator state with one whose next
 * outputs are the given faces. Test-only; the engine has no dice override.
 */
export function rigDice(s: GameState, faces: number[], sides = 6): void {
  const probe = new Rng('rig');
  for (let tries = 0; tries < 5_000_000; tries++) {
    const st: [number, number, number, number] = [probe.u32() | 1, probe.u32(), probe.u32(), probe.u32()];
    const copy: [number, number, number, number] = [st[0], st[1], st[2], st[3]];
    let ok = true;
    for (const f of faces) {
      if (rollDieRaw(copy, sides) !== f) {
        ok = false;
        break;
      }
    }
    if (ok) {
      s.rng = st;
      return;
    }
  }
  throw new Error(`could not rig dice ${faces.join(',')}`);
}

function rollDieRaw(st: [number, number, number, number], sides: number): number {
  return rollDie(st, sides);
}

/** A game past the roll for order, with seat 0 to act first. */
export function playing(n = 4, seed = 'scripted', options = {}, c: EngineContext = ctx): GameState {
  const s = newGame(c, { seats: Array.from({ length: n }, (_, i) => ({ name: `P${i}` })), seed, options });
  // Seat 0 rolls 6+6, everyone else 1+1: seat 0 starts, order 0,1,2,...
  for (let i = 0; i < n; i++) {
    rigDice(s, i === 0 ? [6, 6] : [1, 1]);
    apply(c, s, i, { t: 'rollOrder' });
  }
  return s;
}

export function idx(key: string, c: EngineContext = ctx): number {
  const i = c.b.keyToIndex.get(key);
  if (i === undefined) throw new Error(`no space ${key}`);
  return i;
}

export function own(s: GameState, seat: Seat, keys: string[], c: EngineContext = ctx): void {
  for (const k of keys) s.props[idx(k, c)]!.owner = seat;
}

/** Roll with loaded dice for the active seat. */
export function rollWith(s: GameState, d: [number, number], extra: number[] = [], c: EngineContext = ctx): GameEvent[] {
  rigDice(s, [...d, ...extra]);
  return apply(c, s, s.active, { t: 'roll' });
}

/** Set a seat's cash and book the difference against the bank so the ledger stays balanced. */
export function setCash(s: GameState, seat: Seat, cash: number): void {
  const d = cash - s.players[seat]!.cash;
  s.players[seat]!.cash = cash;
  if (d > 0) s.bank.paidOut += d;
  else s.bank.received -= d;
}

/** Move a jail card from its deck to a seat, keeping the unseen count consistent. */
export function giveCard(s: GameState, seat: Seat, card: string, c: EngineContext = ctx): void {
  const deck = c.b.cards.get(card)!.deck;
  const q = s.decks[deck];
  const i = q.queue.indexOf(card);
  if (i < 0) throw new Error(`card ${card} not in deck`);
  q.queue.splice(i, 1);
  if (i < q.unseen) q.unseen -= 1;
  s.players[seat]!.cards.push(card);
}

/** Put a card on top of its deck (test setup; keeps the deck a permutation). */
export function stackDeck(s: GameState, deck: 'fortune' | 'commons', card: string): void {
  const q = s.decks[deck].queue.filter((c) => c !== card);
  s.decks[deck].queue = [card, ...q];
}

export function topFrame(s: GameState) {
  return s.stack[s.stack.length - 1];
}

export function cashOf(s: GameState): number[] {
  return s.players.map((p) => p.cash);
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
    // Selling a whole set at random outside a debt keeps boards empty and
    // games endless; keep it for debts, where it is a real way to raise cash.
    if (ls.frame !== 'debt') choices = choices.filter((a) => a.t !== 'sellGroup');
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
