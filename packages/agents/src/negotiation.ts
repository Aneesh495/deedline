// Trade proposal generation and evaluation.
//
// Candidate deals target color sets one side can complete: we hold part of
// a set and a single opponent holds the rest (a buy), or we each hold the
// other's missing street (a swap). Cash is sized by bisection so the
// opponent's estimated gain clears the acceptance threshold learned by the
// opponent model, while our own gain stays above our margin. Evaluation is
// pluggable: heuristics use positionValue(), learned agents use their value
// network, and both see the same candidate list.
//
// Coalition effect: a deal is scored on our gain and on the gain it gives
// the counterparty relative to us, so a trade that strengthens the partner
// more than us (and therefore hurts us against the rest of the table) is
// rejected even if it is positive in isolation.

import type { Action, Observation, Seat, TradeOffer, TradeSide } from '@deedline/engine';
import { BANK, propertyDef } from '@deedline/engine';
import type { Econ } from './analysis/econ.ts';
import type { OpponentModel } from './opponent.ts';

export interface DealCandidate {
  to: Seat;
  give: TradeSide;
  take: TradeSide;
  label: string;
}

export interface DealEval {
  /** Change in our value. */
  ours: number;
  /** Change in the counterparty's value, by our estimate. */
  theirs: number;
}

export type DealEvaluator = (obs: Observation, from: Seat, to: Seat, give: TradeSide, take: TradeSide) => DealEval;

export interface NegotiationParams {
  /** Heads-up: our gain must be at least this multiple of theirs (trades are zero-sum). */
  greed: number;
  /**
   * Three or more players: a deal that helps both parties also helps both
   * against everyone else, so we accept being the smaller winner down to
   * greed * multiFactor of their gain.
   */
  multiFactor: number;
  /** Minimum gain worth proposing or accepting, in money. */
  minGain: number;
  /** Fraction of cash above reserve we will commit to one deal. */
  cashShare: number;
  /** Turns to wait before re-proposing a deal that was refused or ignored. */
  backoffTurns: number;
}

export const DEFAULT_NEGOTIATION: NegotiationParams = { greed: 1.1, multiFactor: 0.55, minGain: 20, cashShare: 0.7, backoffTurns: 6 };

export function effectiveGreed(np: NegotiationParams, livingPlayers: number): number {
  return livingPlayers <= 2 ? np.greed : np.greed * np.multiFactor;
}

function builtGroup(e: Econ, obs: Observation, group: string): boolean {
  return e.b.groupStreets.get(group)!.some((j) => obs.props[j]!.level > 0);
}

function tradable(e: Econ, obs: Observation, i: number): boolean {
  const def = propertyDef(e.b, i);
  return def.kind !== 'street' || !builtGroup(e, obs, def.group);
}

/** Raw deal structures, before cash sizing. */
export function dealSkeletons(e: Econ, obs: Observation, seat: Seat): { to: Seat; give: number[]; take: number[]; label: string }[] {
  const out: { to: Seat; give: number[]; take: number[]; label: string }[] = [];
  const missing = new Map<Seat, { group: string; spaces: number[] }[]>();
  for (const g of e.b.groupIds) {
    const members = e.b.groupStreets.get(g)!;
    if (builtGroup(e, obs, g)) continue;
    const mine = members.filter((j) => obs.props[j]!.owner === seat);
    const rest = members.filter((j) => obs.props[j]!.owner !== seat);
    if (mine.length === 0 || rest.length === 0) continue;
    const owners = new Set(rest.map((j) => obs.props[j]!.owner));
    if (owners.size !== 1) continue;
    const q = [...owners][0]!;
    if (q === BANK || obs.players[q]!.bankrupt) continue;
    if (!rest.every((j) => tradable(e, obs, j))) continue;
    const list = missing.get(q) ?? [];
    list.push({ group: g, spaces: rest });
    missing.set(q, list);
    out.push({ to: q, give: [], take: rest, label: `buy:${g}` });
  }
  // Swaps: each side completes a set with the other's piece.
  for (const g of e.b.groupIds) {
    const members = e.b.groupStreets.get(g)!;
    if (builtGroup(e, obs, g)) continue;
    const mine = members.filter((j) => obs.props[j]!.owner === seat);
    const rest = members.filter((j) => obs.props[j]!.owner !== seat);
    if (mine.length === 0 || rest.length === 0) continue;
    // We hold part of g and a single opponent q holds the rest of it.
    const others = new Set(rest.map((j) => obs.props[j]!.owner));
    for (const q of others) {
      if (q === BANK || q === seat || obs.players[q]!.bankrupt) continue;
      if (!rest.every((j) => obs.props[j]!.owner === q)) continue;
      // q gets our pieces of some group h where q holds the rest.
      for (const h of e.b.groupIds) {
        if (h === g || builtGroup(e, obs, h)) continue;
        const hm = e.b.groupStreets.get(h)!;
        const ourH = hm.filter((j) => obs.props[j]!.owner === seat);
        const restH = hm.filter((j) => obs.props[j]!.owner !== seat);
        if (ourH.length === 0 || restH.length === 0 || !restH.every((j) => obs.props[j]!.owner === q)) continue;
        out.push({ to: q, give: ourH, take: rest, label: `swap:${g}/${h}` });
      }
    }
  }
  return out;
}

/**
 * Size the cash leg of a deal by bisection on our payment c in [0, cap]
 * (negative c means they pay us). Returns the cheapest acceptable deal.
 */
export function sizeDeal(
  obs: Observation,
  seat: Seat,
  sk: { to: Seat; give: number[]; take: number[]; label: string },
  evaluate: DealEvaluator,
  model: OpponentModel | null,
  np: NegotiationParams,
  cashCap: number,
): { deal: DealCandidate; ev: DealEval } | null {
  const their = obs.players[sk.to]!;
  const threshold = model ? model.get(sk.to).acceptGain : 40;
  const make = (c: number): DealCandidate => ({
    to: sk.to,
    give: { cash: Math.max(0, c), spaces: sk.give.slice(), cards: [] },
    take: { cash: Math.max(0, -c), spaces: sk.take.slice(), cards: [] },
    label: sk.label,
  });
  const lo0 = -Math.min(their.cash, 600);
  let lo = lo0;
  let hi = Math.max(0, Math.floor(cashCap));
  const at = (c: number) => evaluate(obs, seat, sk.to, make(c).give, make(c).take);
  if (at(hi).theirs < threshold) return null;
  for (let k = 0; k < 14 && hi - lo > 5; k++) {
    const mid = Math.floor((lo + hi) / 2);
    if (at(mid).theirs >= threshold) hi = mid;
    else lo = mid;
  }
  const c = Math.round(hi / 5) * 5;
  const deal = make(c);
  if (deal.give.cash > obs.players[seat]!.cash || deal.take.cash > their.cash) return null;
  const ev = at(c);
  const alive = obs.players.filter((p) => !p.bankrupt).length;
  if (ev.ours < np.minGain) return null;
  if (ev.ours < effectiveGreed(np, alive) * Math.max(0, ev.theirs)) return null;
  if (deal.give.spaces.length + deal.take.spaces.length === 0) return null;
  return { deal, ev };
}

export function bestDeal(
  e: Econ,
  obs: Observation,
  seat: Seat,
  evaluate: DealEvaluator,
  model: OpponentModel | null,
  np: NegotiationParams,
  cashCap: number,
  skip: (to: Seat, key: string) => boolean,
): { deal: DealCandidate; ev: DealEval } | null {
  let best: { deal: DealCandidate; ev: DealEval } | null = null;
  for (const sk of dealSkeletons(e, obs, seat)) {
    if (skip(sk.to, dealKey(sk.to, sk.give, sk.take))) continue;
    const r = sizeDeal(obs, seat, sk, evaluate, model, np, cashCap);
    if (r && (!best || r.ev.ours - r.ev.theirs > best.ev.ours - best.ev.theirs)) best = r;
  }
  return best;
}

/** Accept rule shared by agents: a clear gain for us that does not lift the partner too far above us. */
export function acceptable(ev: DealEval, np: NegotiationParams, livingPlayers: number): boolean {
  return ev.ours >= np.minGain * 0.5 && ev.ours >= effectiveGreed(np, livingPlayers) * Math.max(0, ev.theirs) * 0.9;
}

/**
 * Keep the incoming asset bundle and adjust the net cash until it clears
 * our acceptance threshold. Prefer the smallest change the other seat might
 * accept. A bot only counters an original offer, which bounds the exchange.
 */
export function cashCounter(
  obs: Observation,
  offer: TradeOffer,
  evaluate: DealEvaluator,
  params: NegotiationParams,
  reserve: number,
  opponentGain: number,
): Extract<Action, { t: 'propose' }> | null {
  if (offer.counterTo !== null) return null;
  const { from, to } = offer;
  const living = obs.players.filter((player) => !player.bankrupt).length;
  let low = -obs.players[from]!.cash;
  const outgoing = Math.max(0, Math.floor(obs.players[to]!.cash - reserve));
  let high = Math.min(outgoing, offer.take.cash - offer.give.cash - 1);
  const at = (cash: number) => {
    const give = { ...offer.take, cash: Math.max(0, cash) };
    const take = { ...offer.give, cash: Math.max(0, -cash) };
    return { give, take, gain: evaluate(obs, to, from, give, take) };
  };
  if (low > high || !acceptable(at(low).gain, params, living)) return null;
  while (low < high) {
    const mid = Math.floor(low + (high - low + 1) / 2);
    if (acceptable(at(mid).gain, params, living)) low = mid;
    else high = mid - 1;
  }
  const { give, take, gain } = at(low);
  if (!(gain.theirs >= opponentGain)) return null;
  return { t: 'propose', to: from, give, take, counterTo: offer.id };
}

/** Remembers refused deal skeletons so the same offer is not repeated every turn. */
export class DealMemory {
  private until = new Map<string, number>();
  refused(key: string, turn: number, backoff: number): void {
    this.until.set(key, turn + backoff);
    if (this.until.size > 256) this.until.delete(this.until.keys().next().value!);
  }
  blocked(key: string, turn: number): boolean {
    return (this.until.get(key) ?? -1) > turn;
  }
}

export function dealKey(to: Seat, give: number[], take: number[]): string {
  return `${to}|${give.slice().sort((a, b) => a - b).join(',')}|${take.slice().sort((a, b) => a - b).join(',')}`;
}
