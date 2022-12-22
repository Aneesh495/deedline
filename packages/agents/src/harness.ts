// Headless game loop shared by tests, the arena, training and the server's
// bot driver. It owns scheduling policy that the rules leave open:
//
// - The seat the engine waits on is asked first. Before it resolves the
//   decision it may issue management commands (bounded per decision).
// - At the start of every turn each other solvent seat gets one bounded
//   management window, in turn order, so off-turn building and trading
//   happen in headless games as they would at a table.
// - A new trade offer is shown to its recipient immediately, who may accept,
//   decline, counter or ignore it. Counter chains are bounded.
//
// Every command goes through engine validation. Illegal or missing required
// commands are replaced by safeFallback() and counted.

import type { Action, EngineContext, GameEvent, GameState, GameStatus, Seat } from '@deedline/engine';
import {
  apply,
  checkInvariants,
  decisionSeats,
  eventsFor,
  isOver,
  legalSet,
  netWorth,
  newGame,
  observe,
  propertyDef,
  stateHash,
  validate,
} from '@deedline/engine';
import type { Agent } from './agent.ts';
import { agentRng, safeFallback } from './agent.ts';

const MANAGEMENT = new Set<Action['t']>(['build', 'sell', 'sellGroup', 'mortgage', 'unmortgage', 'propose', 'respond', 'cancelOffer']);

export interface HarnessOptions {
  gameId: string;
  seed: string;
  turnCap: number | null;
  /** Check engine invariants after every command (slow; for audits). */
  audit?: boolean;
  /** Keep the full command list in the record. */
  record?: boolean;
  /** Hash the state every N commands into the record (0 = never). */
  hashEvery?: number;
  maxCommands?: number;
  /**
   * Starting-cash adjustment per seat for handicap experiments. Booked
   * against the bank so the ledger stays balanced. Not a classic rule.
   */
  cashDelta?: number[];
  managementPerDecision?: number;
  offTurnPerSeat?: number;
  counterDepth?: number;
  onEvents?: (events: GameEvent[], s: GameState) => void;
}

export interface SeatRecord {
  seat: Seat;
  agent: string;
  kind: string;
}

export interface SeatStats {
  /** Accepted trades this seat was a party to. */
  trades: number;
  offersMade: number;
  buys: number;
  auctionWins: number;
  auctionSpend: number;
  /** Deeds bought at auction below list price (sum of list minus paid). */
  auctionDiscount: number;
  builds: number;
  mortgages: number;
  debts: number;
  /** Turn at which the seat went bankrupt, or null. */
  outAtTurn: number | null;
  /** Lowest cash seen after any command. */
  minCash: number;
  /** Turn at which the seat first owned a complete color set, or null. */
  firstSetTurn: number | null;
}

export interface GameRecord {
  schema: 'deedline.gamerecord/1';
  gameId: string;
  seed: string;
  board: string;
  rules: string;
  seats: SeatRecord[];
  status: GameStatus;
  winner: Seat | null;
  /** Turn order decided by the opening roll. */
  order: Seat[];
  /** 1 = winner. Capped games rank survivors by net worth and are censored. */
  ranks: number[];
  eliminated: Seat[];
  turns: number;
  commands: number;
  finalCash: number[];
  finalNetWorth: number[];
  counts: Record<string, number>;
  /** Per-seat activity, for ablations, coalition and liquidity studies. */
  perSeat: SeatStats[];
  fallbacks: number;
  illegal: number;
  decisionMs: number[];
  finalHash: string;
  hashes?: { n: number; h: string }[];
  actions?: { seat: Seat; a: Action }[];
  error?: string;
}

const COUNTED = ['buy', 'auctionStart', 'auctionEnd', 'trade', 'offer', 'bankrupt', 'build', 'sell', 'mortgage', 'unmortgage', 'shortage', 'jail', 'card', 'debt', 'place'];

export function runGame(ctx: EngineContext, agents: Agent[], o: HarnessOptions): GameRecord {
  const n = agents.length;
  const s = newGame(ctx, { seats: agents.map((a, i) => ({ name: `${a.id}#${i}` })), seed: o.seed, options: { turnCap: o.turnCap } });
  o.cashDelta?.forEach((d, i) => {
    const p = s.players[i];
    if (!p || !d) return;
    const delta = Math.max(-p.cash, Math.trunc(d));
    p.cash += delta;
    if (delta > 0) s.bank.paidOut += delta;
    else s.bank.received -= delta;
  });
  const rngs = agents.map((a, i) => agentRng(o.seed, i, a.id));
  agents.forEach((a, i) => a.reset?.(i, n));
  const counts: Record<string, number> = {};
  for (const k of COUNTED) counts[k] = 0;
  const decisionMs = agents.map(() => 0);
  const actions: { seat: Seat; a: Action }[] = [];
  const hashes: { n: number; h: string }[] = [];
  let fallbacks = 0;
  let illegal = 0;
  let commands = 0;
  const maxCommands = o.maxCommands ?? 400_000;
  const perDecision = o.managementPerDecision ?? 24;
  const offTurn = o.offTurnPerSeat ?? 6;
  const counterDepth = o.counterDepth ?? 2;
  let lastPolledTurn = -1;
  const perSeat: SeatStats[] = agents.map(() => ({
    trades: 0,
    offersMade: 0,
    buys: 0,
    auctionWins: 0,
    auctionSpend: 0,
    auctionDiscount: 0,
    builds: 0,
    mortgages: 0,
    debts: 0,
    outAtTurn: null,
    minCash: ctx.r.startingCash,
    firstSetTurn: null,
  }));
  const tally = (ev: GameEvent[]): void => {
    for (const e of ev) {
      switch (e.e) {
        case 'trade':
          perSeat[e.from]!.trades++;
          perSeat[e.to]!.trades++;
          break;
        case 'offer':
          perSeat[e.from]!.offersMade++;
          break;
        case 'buy':
          perSeat[e.seat]!.buys++;
          break;
        case 'auctionEnd':
          if (e.winner >= 0) {
            const st = perSeat[e.winner]!;
            st.auctionWins++;
            st.auctionSpend += e.amount;
            if (e.item.kind === 'deed') st.auctionDiscount += propertyDef(ctx.b, e.item.space).price - e.amount;
          }
          break;
        case 'build':
        case 'place':
          perSeat[e.seat]!.builds++;
          break;
        case 'mortgage':
          perSeat[e.seat]!.mortgages++;
          break;
        case 'debt':
          perSeat[e.seat]!.debts++;
          break;
        case 'bankrupt':
          perSeat[e.seat]!.outAtTurn = s.turn;
          break;
        default:
          break;
      }
    }
    for (const p of s.players) {
      const st = perSeat[p.seat]!;
      if (!p.bankrupt && p.cash < st.minCash) st.minCash = p.cash;
      if (st.firstSetTurn === null && !p.bankrupt) {
        for (const g of ctx.b.groupIds) {
          if (ctx.b.groupStreets.get(g)!.every((j) => s.props[j]!.owner === p.seat)) {
            st.firstSetTurn = s.turn;
            break;
          }
        }
      }
    }
  };

  const doApply = (seat: Seat, a: Action): GameEvent[] => {
    const ev = apply(ctx, s, seat, a);
    commands++;
    if (o.record) actions.push({ seat, a });
    for (const e of ev) if (e.e in counts) counts[e.e]! += 1;
    tally(ev);
    if (o.audit) {
      const bad = checkInvariants(ctx, s);
      if (bad.length) throw new Error(`invariant failure after command ${commands}: ${bad.join('; ')}`);
    }
    if (o.hashEvery && commands % o.hashEvery === 0) hashes.push({ n: s.seq, h: stateHash(s) });
    o.onEvents?.(ev, s);
    agents.forEach((ag, i) => {
      if (ag.notify) ag.notify(eventsFor(ev, i));
    });
    return ev;
  };

  const ask = (seat: Seat): Action | null => {
    const t0 = performance.now();
    const legal = legalSet(ctx, s, seat);
    let a: Action | null = null;
    try {
      a = agents[seat]!.act({ ctx, obs: observe(s, seat), legal, seat, rng: rngs[seat]! });
    } catch {
      a = null;
      illegal++;
    }
    decisionMs[seat]! += performance.now() - t0;
    return a;
  };

  /** Show a fresh offer to its recipient; follow a bounded counter chain. */
  const offerRound = (offerId: number, depth: number): void => {
    const offer = s.offers.find((x) => x.id === offerId);
    if (!offer || isOver(s)) return;
    const seat = offer.to;
    const a = ask(seat);
    if (!a) return;
    if ((a.t === 'respond' && a.offer === offerId) || (a.t === 'propose' && a.counterTo === offerId && depth < counterDepth)) {
      if (validate(ctx, s, seat, a) === null) {
        const ev = doApply(seat, a);
        if (a.t === 'propose') {
          const made = ev.find((e) => e.e === 'offer');
          if (made && made.e === 'offer') offerRound(made.id, depth + 1);
        }
      } else illegal++;
    }
  };

  /** Apply an optional command if legal; returns true if something happened. */
  const optional = (seat: Seat, a: Action): boolean => {
    if (!MANAGEMENT.has(a.t)) return false;
    if (validate(ctx, s, seat, a) !== null) {
      illegal++;
      return false;
    }
    const ev = doApply(seat, a);
    if (a.t === 'propose') {
      const made = ev.find((e) => e.e === 'offer');
      if (made && made.e === 'offer') offerRound(made.id, 0);
    }
    return true;
  };

  let error: string | undefined;
  try {
    while (!isOver(s) && commands < maxCommands) {
      // Off-turn management window at the start of each turn.
      const top = s.stack[s.stack.length - 1];
      if (s.status === 'playing' && top?.k === 'turn' && top.step === 'pre' && !top.rolled && s.turn !== lastPolledTurn) {
        lastPolledTurn = s.turn;
        for (let k = 1; k < n; k++) {
          const seat = s.order[(s.order.indexOf(s.active) + k) % n]!;
          if (s.players[seat]!.bankrupt) continue;
          for (let m = 0; m < offTurn && !isOver(s); m++) {
            const a = ask(seat);
            if (!a || !optional(seat, a)) break;
          }
        }
        if (isOver(s)) break;
      }
      const pending = decisionSeats(s);
      if (!pending.length) throw new Error(`no decision seat at frame ${s.stack[s.stack.length - 1]?.k}`);
      const seat = pending[0]!;
      let resolved = false;
      for (let m = 0; m <= perDecision && !resolved && !isOver(s); m++) {
        if (!decisionSeats(s).includes(seat)) {
          resolved = true;
          break;
        }
        let a = m < perDecision ? ask(seat) : null;
        if (a && MANAGEMENT.has(a.t)) {
          if (optional(seat, a)) continue;
          a = null;
        }
        if (!a || validate(ctx, s, seat, a) !== null) {
          if (a) illegal++;
          fallbacks++;
          a = safeFallback(legalSet(ctx, s, seat));
          if (!a) throw new Error(`no fallback for seat ${seat} at ${s.stack[s.stack.length - 1]?.k}`);
        }
        doApply(seat, a);
        resolved = true;
      }
    }
  } catch (e) {
    error = (e as Error).message;
  }

  const finalNetWorth = s.players.map((p) => netWorth(ctx, s, p.seat));
  const ranks = rankSeats(s, finalNetWorth);
  return {
    schema: 'deedline.gamerecord/1',
    gameId: o.gameId,
    seed: o.seed,
    board: ctx.b.config.id,
    rules: ctx.r.id,
    seats: agents.map((a, i) => ({ seat: i, agent: a.id, kind: a.kind })),
    status: error ? 'capped' : s.status,
    winner: s.winner,
    order: s.order.slice(),
    ranks,
    eliminated: s.eliminated.slice(),
    turns: s.turn,
    commands,
    finalCash: s.players.map((p) => p.cash),
    finalNetWorth,
    counts,
    perSeat,
    fallbacks,
    illegal,
    decisionMs: decisionMs.map((x) => Math.round(x)),
    finalHash: stateHash(s),
    ...(o.hashEvery ? { hashes } : {}),
    ...(o.record ? { actions } : {}),
    ...(error ? { error } : {}),
  };
}

/**
 * Winner is rank 1. Bankrupt seats rank below every survivor, later
 * eliminations ranking higher. Survivors of a capped game are ordered by
 * net worth; those ranks are descriptive only.
 */
export function rankSeats(s: GameState, worth: number[]): number[] {
  const n = s.players.length;
  const ranks = new Array<number>(n).fill(0);
  const survivors = s.players.filter((p) => !p.bankrupt).map((p) => p.seat);
  survivors.sort((a, b) => (worth[b]! - worth[a]!) || a - b);
  survivors.forEach((seat, i) => (ranks[seat] = i + 1));
  const elim = s.eliminated.slice().reverse();
  elim.forEach((seat, i) => (ranks[seat] = survivors.length + i + 1));
  return ranks;
}
