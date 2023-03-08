// Economic heuristic agent: the tuned hand-written baseline.
//
// Decisions follow one rule of thumb each, all expressed in money:
// - Keep a liquidity reserve sized from the rent the seat is likely to face
//   on its next turn (expected plus a share of the largest likely rent).
// - Buy or bid up to the deed's value to us plus the value of denying an
//   opponent their set, never dipping below the reserve unless the deed
//   completes one of our sets.
// - Build where the next level adds the most rent per unit cost while cash
//   stays above the reserve; lift mortgages on sets we could build.
// - Leave jail early while many deeds are unowned; stay late in the game.
// - Raise cash in debt by giving up the least income per unit of cash.
// - Trade to complete sets, sized against an opponent acceptance model.

import type { Action, GameEvent, Observation, Seat, StreetDef, TradeSide } from '@deedline/engine';
import { BANK, propertyDef } from '@deedline/engine';
import type { Agent, DecisionContext } from './agent.ts';
import { safeFallback } from './agent.ts';
import type { Econ } from './analysis/econ.ts';
import { buildGain, econ, exposure, living, rentNow } from './analysis/econ.ts';
import type { NegotiationParams } from './negotiation.ts';
import { DealMemory, acceptable, bestDeal, cashCounter, dealKey } from './negotiation.ts';
import { OpponentModel } from './opponent.ts';
import type { ValuationParams } from './valuation.ts';
import { blockValue, deedValue, positionValue, withTrade } from './valuation.ts';

export interface HeuristicParams {
  valuation: ValuationParams;
  negotiation: NegotiationParams;
  /** Reserve = reserveMult * (expected + 0.5 * worst likely rent) + reserveFloor. */
  reserveMult: number;
  reserveFloor: number;
  /** Buy when value >= price * buyMargin. */
  buyMargin: number;
  /** Buy any deed when cash after paying stays at or above this. */
  alwaysBuyAbove: number;
  /**
   * Weight on the deed's value to the strongest opponent. In an n-player
   * game an opponent's gain costs us about 1/(n-1) of our own gain, so the
   * denial term is denialWeight * opponentValue / (n - 1).
   */
  denialWeight: number;
  /** Auction reservation as a fraction of value. */
  bidFactor: number;
  /** Build when marginal rent per round per unit cost exceeds this. */
  buildRoi: number;
  /** Leave jail while the fraction of deeds owned is below this. */
  jailLeaveOwned: number;
  /** Trades proposed per own turn. */
  proposalsPerTurn: number;
  /** Use the opponent model when sizing bids and offers. */
  modelOpponents: boolean;
  /** Disable trading entirely (ablation). */
  trade: boolean;
  cashCounters: boolean;
}

export const DEFAULT_HEURISTIC: HeuristicParams = {
  valuation: {
    horizonRounds: 40,
    discount: 0.97,
    completionWeight: 0.35,
    blockWeight: 0.5,
    developLevel: 3,
    riskWeight: 0.5,
  },
  negotiation: { greed: 1.1, multiFactor: 0.55, minGain: 20, cashShare: 0.7, backoffTurns: 6 },
  reserveMult: 1.0,
  reserveFloor: 50,
  buyMargin: 0.9,
  alwaysBuyAbove: 350,
  denialWeight: 1.0,
  bidFactor: 0.95,
  buildRoi: 0.002,
  jailLeaveOwned: 0.55,
  proposalsPerTurn: 1,
  modelOpponents: true,
  trade: true,
  cashCounters: false,
};

export type HeuristicPatch = Partial<Omit<HeuristicParams, 'valuation' | 'negotiation'>> & {
  valuation?: Partial<ValuationParams>;
  negotiation?: Partial<NegotiationParams>;
};

export function mergeParams(base: HeuristicParams, patch: HeuristicPatch): HeuristicParams {
  return {
    ...base,
    ...patch,
    valuation: { ...base.valuation, ...(patch.valuation ?? {}) },
    negotiation: { ...base.negotiation, ...(patch.negotiation ?? {}) },
  };
}

export class HeuristicAgent implements Agent {
  readonly id: string;
  readonly kind = 'heuristic';
  readonly p: HeuristicParams;
  private model: OpponentModel | null = null;
  private proposedTurn = -1;
  private proposedCount = 0;
  private proposedTo = new Set<Seat>();
  private seat: Seat = -1;
  private memory = new DealMemory();
  private sentKeys = new Map<number, string>();
  private lastTurn = 0;

  constructor(id = 'heuristic', params: HeuristicParams = DEFAULT_HEURISTIC) {
    this.id = id;
    this.p = params;
  }

  reset(seat: Seat): void {
    this.seat = seat;
    this.model = null;
    this.proposedTurn = -1;
    this.proposedCount = 0;
    this.proposedTo = new Set();
    this.memory = new DealMemory();
    this.sentKeys = new Map();
  }

  notify(events: GameEvent[]): void {
    this.model?.observe(events);
    for (const ev of events) {
      if (ev.e === 'turn') this.lastTurn = ev.turn;
      if (ev.e === 'offerClosed' && this.sentKeys.has(ev.id)) {
        if (ev.result !== 'accepted') this.memory.refused(this.sentKeys.get(ev.id)!, this.lastTurn, this.p.negotiation.backoffTurns);
        this.sentKeys.delete(ev.id);
      }
    }
  }

  /** Our value of a deed plus what keeping it from the strongest rival is worth. */
  acquisitionValue(e: Econ, obs: Observation, i: number, seat: Seat): number {
    const vp = this.p.valuation;
    const rivals = living(obs).filter((q) => q !== seat);
    let denial = 0;
    for (const q of rivals) denial = Math.max(denial, deedValue(e, obs, i, q, vp));
    const share = rivals.length ? this.p.denialWeight / rivals.length : 0;
    return deedValue(e, obs, i, seat, vp) + Math.max(blockValue(e, obs, i, seat, vp), denial * share);
  }

  reserve(e: Econ, obs: Observation, seat: Seat): number {
    const ex = exposure(e, obs, seat);
    return this.p.reserveMult * (ex.expected + 0.5 * ex.worst) + this.p.reserveFloor;
  }

  act(d: DecisionContext): Action | null {
    const e = econ(d.ctx);
    if (!this.model) this.model = new OpponentModel(d.ctx, d.obs.players.length);
    const { legal, obs, seat } = d;
    const has = (t: Action['t']) => legal.simple.find((a) => a.t === t);

    // Answer incoming offers first, whatever the frame.
    for (const id of legal.respond) {
      const o = obs.offers.find((x) => x.id === id);
      if (!o) continue;
      const eligible = this.p.trade && legal.acceptable.includes(id);
      const ok = eligible && acceptable(this.evalDeal(e, obs, o.to, o.from, o.take, o.give), this.p.negotiation, living(obs).length);
      if (!ok && eligible && this.p.cashCounters && legal.canPropose && legal.frame === 'turn') {
        const model = this.p.modelOpponents ? this.model.get(o.from).acceptGain : 0;
        const counter = cashCounter(obs, o, (_obs, from, to, give, take) => this.evalDeal(e, obs, from, to, give, take), this.p.negotiation, this.reserve(e, obs, seat), model);
        if (counter) return counter;
      }
      return { t: 'respond', offer: id, accept: ok };
    }

    switch (legal.frame) {
      case 'orderRoll':
        return has('rollOrder') ?? null;
      case 'buy':
        return this.buyDecision(e, d);
      case 'auction':
        return this.auctionDecision(e, d);
      case 'debt':
        return this.raise(e, d) ?? safeFallback(legal);
      case 'shortage':
        return legal.declare ? { t: 'declare', count: this.shortageCount(e, obs, seat, legal.declare) } : null;
      case 'place':
        return legal.place.length ? { t: 'place', space: this.bestLot(e, obs, seat, legal.place) } : null;
      case 'transferFee': {
        const i = legal.fee[0]!;
        const lift = propertyDef(e.b, i).unmortgage;
        return { t: 'feeChoice', space: i, unmortgage: obs.players[seat]!.cash - lift >= this.reserve(e, obs, seat) };
      }
      case 'turn': {
        const mgmt = this.manage(e, d);
        if (mgmt) return mgmt;
        if (!legal.mustAct) return null;
        if (has('payJailFine') || has('useJailCard')) {
          if (this.leaveJail(e, obs)) return has('useJailCard') ?? has('payJailFine') ?? has('roll')!;
        }
        return has('roll') ?? has('endTurn') ?? null;
      }
      default:
        return legal.mustAct ? safeFallback(legal) : null;
    }
  }

  private baseCache: { obs: Observation; values: Map<Seat, number> } | null = null;

  /** Position value before a hypothetical deal; cached per observation object. */
  private baseValue(e: Econ, obs: Observation, seat: Seat): number {
    if (!this.baseCache || this.baseCache.obs !== obs) this.baseCache = { obs, values: new Map() };
    let v = this.baseCache.values.get(seat);
    if (v === undefined) {
      v = positionValue(e, obs, seat, this.p.valuation);
      this.baseCache.values.set(seat, v);
    }
    return v;
  }

  private evalDeal(e: Econ, obs: Observation, from: Seat, to: Seat, give: TradeSide, take: TradeSide) {
    const vp = this.p.valuation;
    const after = withTrade(obs, from, to, give, take);
    return {
      ours: positionValue(e, after, from, vp) - this.baseValue(e, obs, from),
      theirs: positionValue(e, after, to, vp) - this.baseValue(e, obs, to),
    };
  }

  private leaveJail(e: Econ, obs: Observation): boolean {
    const owned = e.b.properties.filter((i) => obs.props[i]!.owner !== BANK).length / e.b.properties.length;
    if (owned < this.p.jailLeaveOwned) return true;
    // Late game: stay unless the board outside is cheap for us.
    const ex = exposure(e, obs, this.seat);
    return ex.expected < 20;
  }

  private buyDecision(e: Econ, d: DecisionContext): Action {
    const { obs, seat, legal } = d;
    const f = obs.stack[obs.stack.length - 1] as Extract<typeof obs.stack[number], { k: 'buy' }>;
    const def = propertyDef(e.b, f.space);
    const value = this.acquisitionValue(e, obs, f.space, seat);
    const cash = obs.players[seat]!.cash;
    const reserve = this.reserve(e, obs, seat);
    const completes = def.kind === 'street' && e.b.groupStreets.get(def.group)!.every((j) => j === f.space || obs.props[j]!.owner === seat);
    const wants = value >= def.price * this.p.buyMargin;
    if (cash - def.price >= Math.max(this.p.alwaysBuyAbove, reserve)) return { t: 'buy' };
    if (wants && (cash - def.price >= reserve || (completes && cash >= def.price))) {
      return legal.simple.find((a) => a.t === 'buy') ?? { t: 'decline' };
    }
    // Raise cash for a set-completing deed by mortgaging non-set holdings.
    if (completes && cash < def.price && legal.mortgage.length) {
      const m = this.cheapestMortgage(e, obs, seat, legal.mortgage);
      if (m !== null) return { t: 'mortgage', space: m };
    }
    if (wants && cash >= def.price && cash - def.price >= reserve * 0.5 && value >= def.price * 1.3) return { t: 'buy' };
    return { t: 'decline' };
  }

  private auctionDecision(e: Econ, d: DecisionContext): Action {
    const { obs, seat, legal } = d;
    const f = obs.stack[obs.stack.length - 1] as Extract<typeof obs.stack[number], { k: 'auction' }>;
    if (!legal.bid) return { t: 'pass' };
    let value: number;
    if (f.item.kind === 'deed') {
      value = this.acquisitionValue(e, obs, f.item.space, seat) * this.p.bidFactor;
    } else {
      // A scarce building: worth its rent gain on our best lot.
      const lots = legal.bid ? this.placeable(e, obs, seat) : [];
      if (!lots.length) return { t: 'pass' };
      const best = Math.max(...lots.map((i) => buildGain(e, obs, i, seat)));
      value = best * 25 + 40;
    }
    const cash = obs.players[seat]!.cash;
    const cap = Math.min(value, cash - this.p.reserveFloor);
    if (legal.bid.min <= cap) {
      // Raise by about a tenth of the remaining room to our cap (at least the
      // minimum step) so bidding wars settle in a handful of bids; jump toward
      // the cap when the opponent model expects the leader to go high anyway.
      let amt = legal.bid.min + Math.max(0, Math.floor(((cap - legal.bid.min) * 0.1) / 5) * 5);
      if (this.p.modelOpponents && f.item.kind === 'deed' && f.leader >= 0 && this.model) {
        const exp = this.model.predictedMaxBid(f.leader, propertyDef(e.b, f.item.space).price);
        if (exp > amt && exp < cap) amt = Math.min(cap, Math.max(amt, Math.floor(exp * 0.9)));
      }
      return { t: 'bid', amount: Math.max(legal.bid.min, Math.min(Math.floor(amt), legal.bid.max)) };
    }
    return { t: 'pass' };
  }

  private placeable(e: Econ, obs: Observation, seat: Seat): number[] {
    const out: number[] = [];
    for (const g of e.b.groupIds) {
      const list = e.b.groupStreets.get(g)!;
      if (!list.every((j) => obs.props[j]!.owner === seat && !obs.props[j]!.mortgaged)) continue;
      const min = Math.min(...list.map((j) => obs.props[j]!.level));
      for (const j of list) if (obs.props[j]!.level === min && min < 5) out.push(j);
    }
    return out;
  }

  /** Optional management on a turn frame: unmortgage, build, propose. */
  private manage(e: Econ, d: DecisionContext): Action | null {
    const { obs, seat, legal } = d;
    const me = obs.players[seat]!;
    const reserve = this.reserve(e, obs, seat);
    let spare = me.cash - reserve;

    // Lift mortgages on streets of complete sets first: they block building.
    if (legal.unmortgage.length && spare > 0) {
      const ranked = legal.unmortgage
        .map((i) => {
          const def = propertyDef(e.b, i);
          const setBonus = def.kind === 'street' && e.b.groupStreets.get(def.group)!.every((j) => obs.props[j]!.owner === seat) ? 3 : 1;
          return { i, score: (e.stay.perTurn[i]! * def.price * setBonus) / def.unmortgage, cost: def.unmortgage };
        })
        .sort((a, b) => b.score - a.score);
      const top = ranked[0]!;
      if (top.cost <= spare && top.score > 0.02) return { t: 'unmortgage', space: top.i };
    }

    if (legal.build.length && spare > 0) {
      let best = -1;
      let bestRoi = this.p.buildRoi;
      for (const i of legal.build) {
        const def = propertyDef(e.b, i) as StreetDef;
        if (def.houseCost > spare) continue;
        const roi = buildGain(e, obs, i, seat) / def.houseCost;
        if (roi > bestRoi) {
          bestRoi = roi;
          best = i;
        }
      }
      if (best >= 0) return { t: 'build', space: best };
    }
    spare = me.cash - reserve;

    // Propose only on our own turn before rolling: one negotiation window per turn.
    const top = obs.stack[obs.stack.length - 1];
    const ownPreRoll = legal.mustAct && top?.k === 'turn' && top.step === 'pre' && !top.rolled && obs.active === seat;
    if (this.p.trade && legal.canPropose && obs.status === 'playing' && ownPreRoll) {
      if (this.proposedTurn !== obs.turn) {
        this.proposedTurn = obs.turn;
        this.proposedCount = 0;
        this.proposedTo = new Set();
      }
      if (this.proposedCount < this.p.proposalsPerTurn) {
        this.proposedCount++;
        const cap = Math.max(0, spare * this.p.negotiation.cashShare);
        const r = bestDeal(
          e,
          obs,
          seat,
          (o, from, to, give, take) => this.evalDeal(e, o, from, to, give, take),
          this.p.modelOpponents ? this.model : null,
          this.p.negotiation,
          cap,
          (to, key) => this.proposedTo.has(to) || this.memory.blocked(key, obs.turn) || obs.offers.some((x) => x.from === seat && x.to === to),
        );
        if (r) {
          this.proposedTo.add(r.deal.to);
          this.model?.recordSent(obs.nextOfferId, r.deal.to, r.ev.theirs);
          this.sentKeys.set(obs.nextOfferId, dealKey(r.deal.to, r.deal.give.spaces, r.deal.take.spaces));
          return { t: 'propose', to: r.deal.to, give: r.deal.give, take: r.deal.take };
        }
      }
    }
    return null;
  }

  private cheapestMortgage(e: Econ, obs: Observation, seat: Seat, options: number[]): number | null {
    let best: number | null = null;
    let bestScore = Infinity;
    for (const i of options) {
      const def = propertyDef(e.b, i);
      const inSet = def.kind === 'street' && e.b.groupStreets.get(def.group)!.every((j) => obs.props[j]!.owner === seat);
      const loss = e.stay.perTurn[i]! * rentNow(e, obs, i) * 40 + (inSet ? 400 : 0);
      const score = loss / def.mortgage;
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return best;
  }

  /** Raise cash for a debt, giving up the least income per unit raised. */
  private raise(e: Econ, d: DecisionContext): Action | null {
    const { legal, obs, seat } = d;
    const pay = legal.simple.find((a) => a.t === 'payDebt');
    if (pay) return pay;
    const br = legal.simple.find((a) => a.t === 'bankrupt');
    if (br) return br;
    // Mortgage idle deeds before selling buildings; sell buildings from the
    // set whose next level earns the least.
    const m = legal.mortgage.length ? this.cheapestMortgage(e, obs, seat, legal.mortgage) : null;
    const sell = legal.sell
      .map((i) => ({ i, loss: buildGain(e, obs, i, seat) / ((propertyDef(e.b, i) as StreetDef).houseCost / 2) }))
      .sort((a, b) => a.loss - b.loss)[0];
    if (m !== null) {
      const def = propertyDef(e.b, m);
      const inSet = def.kind === 'street' && e.b.groupStreets.get(def.group)!.every((j) => obs.props[j]!.owner === seat);
      if (!inSet || !sell) return { t: 'mortgage', space: m };
    }
    if (sell) return { t: 'sell', space: sell.i };
    if (legal.sellGroups.length) {
      const g = legal.sellGroups[0]!;
      return { t: 'sellGroup', group: g.group, levels: new Array<number>(g.size).fill(0) };
    }
    if (m !== null) return { t: 'mortgage', space: m };
    return null;
  }

  private shortageCount(e: Econ, obs: Observation, seat: Seat, range: { min: number; max: number }): number {
    const spare = obs.players[seat]!.cash - this.reserve(e, obs, seat);
    const lots = this.placeable(e, obs, seat);
    if (!lots.length) return range.min;
    const cost = Math.min(...lots.map((i) => (propertyDef(e.b, i) as StreetDef).houseCost));
    return Math.max(range.min, Math.min(range.max, Math.floor(spare / cost)));
  }

  private bestLot(e: Econ, obs: Observation, seat: Seat, lots: number[]): number {
    let best = lots[0]!;
    let g = -Infinity;
    for (const i of lots) {
      const v = buildGain(e, obs, i, seat);
      if (v > g) {
        g = v;
        best = i;
      }
    }
    return best;
  }
}

export function livingCount(obs: Observation): number {
  return living(obs).length;
}
