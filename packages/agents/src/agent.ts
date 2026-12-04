// The contract between bots and the game loop.
//
// An agent sees exactly what a human in its seat sees: the seat projection
// and the legal action summary. It may return a required decision, an
// optional management command, or null when it has nothing optional to do.
// Whatever it returns is validated by the engine before use; an illegal or
// missing required decision is replaced by safeFallback(), so a buggy or
// slow bot can never stall or corrupt a game.

import type { Action, EngineContext, GameEvent, GameState, LegalSet, Observation, Seat, TradeOffer } from '@deedline/engine';
export type { Observation };
import { Rng, enumerateActions, validate } from '@deedline/engine';

export interface DecisionContext {
  ctx: EngineContext;
  obs: Observation;
  legal: LegalSet;
  seat: Seat;
  rng: Rng;
}

export interface Agent {
  readonly id: string;
  /** Kind label for reports: random, heuristic, search, learned. */
  readonly kind: string;
  act(d: DecisionContext): Action | null;
  /** Events visible to this seat (already filtered for privacy), for opponent modeling. */
  notify?(events: GameEvent[]): void;
  /** Called once before a game starts. */
  reset?(seat: Seat, players: number): void;
}

/**
 * A legal, conservative command for any required decision. It never spends
 * optional money: decline purchases, pass auctions, pay what is owed, raise
 * cash by the cheapest legal step, and keep received mortgages.
 */
export function safeFallback(legal: LegalSet): Action | null {
  const has = (t: Action['t']) => legal.simple.find((a) => a.t === t);
  switch (legal.frame) {
    case 'orderRoll':
      return has('rollOrder') ?? null;
    case 'turn':
      return has('roll') ?? has('endTurn') ?? null;
    case 'buy':
      return has('decline') ?? null;
    case 'auction':
      return has('pass') ?? null;
    case 'debt': {
      const pay = has('payDebt');
      if (pay) return pay;
      const br = has('bankrupt');
      if (br) return br;
      if (legal.sell.length) return { t: 'sell', space: legal.sell[0]! };
      if (legal.mortgage.length) return { t: 'mortgage', space: legal.mortgage[0]! };
      // Hotels the bank cannot exchange for houses: sell the whole set down.
      const g = legal.sellGroups[0];
      if (g) return { t: 'sellGroup', group: g.group, levels: new Array<number>(g.size).fill(0) };
      return null;
    }
    case 'shortage':
      return legal.declare ? { t: 'declare', count: legal.declare.min } : null;
    case 'place':
      return legal.place.length ? { t: 'place', space: legal.place[0]! } : null;
    case 'transferFee':
      return legal.fee.length ? { t: 'feeChoice', space: legal.fee[0]!, unmortgage: false } : null;
    default:
      return enumerateActions(legal)[0] ?? null;
  }
}

/** Settle only the offer currently addressed to this bot. */
export function safeOfferReply(ctx: EngineContext, state: GameState, offer: TradeOffer, action: Action | null): Action {
  const related = action && (action.t === 'respond' ? action.offer === offer.id : action.t === 'propose' && action.counterTo === offer.id);
  if (related && validate(ctx, state, offer.to, action) === null) return action;
  return { t: 'respond', offer: offer.id, accept: false };
}

/** Uniform random over enumerated legal commands, biased toward progress. */
export class RandomAgent implements Agent {
  readonly id: string;
  readonly kind = 'random';
  constructor(id = 'random') {
    this.id = id;
  }
  act(d: DecisionContext): Action | null {
    if (!d.legal.mustAct) return null;
    const all = enumerateActions(d.legal).filter((a) => a.t !== 'bankrupt' || d.legal.simple.length === 1);
    if (!all.length) return safeFallback(d.legal);
    // Progress commands are weighted so that random games finish.
    const progress = all.filter((a) => ['rollOrder', 'roll', 'endTurn', 'buy', 'decline', 'pass', 'payDebt', 'bid', 'declare', 'place', 'feeChoice', 'payJailFine', 'useJailCard'].includes(a.t));
    const pool = progress.length && d.rng.float() < 0.9 ? progress : all;
    return d.rng.pick(pool);
  }
}

export function agentRng(seed: string, seat: Seat, agentId: string): Rng {
  return new Rng(`agent:${seed}:${seat}:${agentId}`);
}
