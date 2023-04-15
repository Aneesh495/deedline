// Learned value agent.
//
// At every decision with more than one candidate, the agent samples one
// observation-consistent full state, applies each candidate on a copy, and
// scores the resulting position with its value network (probability that
// this seat wins). Candidates whose outcome is random (rolling, ending the
// turn) are scored as the current position. Optional management must beat
// standing pat by a margin, which prevents churn such as mortgaging and
// lifting the same deed repeatedly.
//
// Trades use the shared negotiation module with the network as evaluator:
// our gain and the partner's gain are both measured as changes in win
// probability, and the opponent model's acceptance threshold is kept in the
// same unit.
//
// In training mode the agent explores with probability epsilon and records
// the features of the positions it chose, together with its own prediction,
// so the trainer can form temporal-difference targets.

import type { Action, EngineContext, GameEvent, GameState, Observation, Seat, TradeSide } from '@deedline/engine';
import { apply, cloneState, observe } from '@deedline/engine';
import type { Agent, DecisionContext } from '../agent.ts';
import { safeFallback } from '../agent.ts';
import { econ, living } from '../analysis/econ.ts';
import type { Econ } from '../analysis/econ.ts';
import type { Candidate, CandidateOptions } from '../candidates.ts';
import { DEFAULT_CANDIDATES, decisionCandidates, managementCandidates } from '../candidates.ts';
import { determinize } from '../determinize.ts';
import { HeuristicAgent, mergeParams } from '../heuristic.ts';
import { TUNED_HEURISTIC } from '../tuned.ts';
import type { NegotiationParams } from '../negotiation.ts';
import { DealMemory, acceptable, bestDeal, cashCounter, dealKey } from '../negotiation.ts';
import { OpponentModel } from '../opponent.ts';
import { withTrade } from '../valuation.ts';
import { slotMask, slotOrder } from './encode.ts';
import type { ValueModel } from './value.ts';

export interface LearnedParams {
  epsilon: number;
  margin: number;
  /** Include the tuned heuristic's choice as a margin-free candidate. */
  heuristicPrior: boolean;
  /** Let the tuned policy play until only two seats remain. */
  headsUpOnly: boolean;
  trade: boolean;
  cashCounters: boolean;
  negotiation: NegotiationParams;
  modelOpponents: boolean;
  record: boolean;
  candidates: CandidateOptions;
}

export const DEFAULT_LEARNED: LearnedParams = {
  epsilon: 0,
  margin: 0.003,
  heuristicPrior: true,
  headsUpOnly: false,
  trade: true,
  cashCounters: false,
  negotiation: { greed: 1.1, multiFactor: 0.55, minGain: 0.008, cashShare: 0.6, backoffTurns: 6 },
  modelOpponents: true,
  record: false,
  candidates: DEFAULT_CANDIDATES,
};

export interface Sample {
  x: Float32Array;
  mask: Float32Array;
  /** The agent's predicted win distribution for this position. */
  v: Float32Array;
}

export class LearnedAgent implements Agent {
  readonly id: string;
  readonly kind = 'learned';
  readonly value: ValueModel;
  readonly p: LearnedParams;
  samples: Sample[] = [];
  evaluations = 0;
  private seat: Seat = -1;
  private model: OpponentModel | null = null;
  private helper: HeuristicAgent;
  private memory = new DealMemory();
  private sentKeys = new Map<number, string>();
  private proposedTurn = -1;
  private lastTurn = 0;

  constructor(id: string, value: ValueModel, params: Partial<LearnedParams> = {}) {
    this.id = id;
    this.value = value;
    this.p = { ...DEFAULT_LEARNED, ...params, negotiation: { ...DEFAULT_LEARNED.negotiation, ...(params.negotiation ?? {}) } };
    this.helper = new HeuristicAgent('helper', this.p.headsUpOnly && this.p.cashCounters
      ? mergeParams(TUNED_HEURISTIC, { cashCounters: true })
      : TUNED_HEURISTIC);
  }

  reset(seat: Seat): void {
    this.seat = seat;
    this.samples = [];
    this.model = null;
    this.memory = new DealMemory();
    this.sentKeys = new Map();
    this.proposedTurn = -1;
    this.helper.reset(seat);
  }

  notify(events: GameEvent[]): void {
    this.model?.observe(events);
    this.helper.notify(events);
    for (const ev of events) {
      if (ev.e === 'turn') this.lastTurn = ev.turn;
      if (ev.e === 'offerClosed' && this.sentKeys.has(ev.id)) {
        if (ev.result !== 'accepted') this.memory.refused(this.sentKeys.get(ev.id)!, this.lastTurn, this.p.negotiation.backoffTurns);
        this.sentKeys.delete(ev.id);
      }
    }
  }

  private win(e: Econ, obs: Observation, viewer: Seat): number {
    const pr = this.value.probs(e, obs, viewer);
    this.evaluations++;
    return pr[0]!;
  }

  private record(e: Econ, obs: Observation): void {
    if (!this.p.record) return;
    const pr = this.value.probs(e, obs, this.seat);
    this.samples.push({ x: this.value.lastFeatures(), mask: slotMask(obs, this.seat), v: Float32Array.from(pr) });
  }

  act(d: DecisionContext): Action | null {
    if (this.p.headsUpOnly && living(d.obs).length > 2) return this.helper.act(d);
    const e = econ(d.ctx);
    if (!this.model) this.model = new OpponentModel(d.ctx, d.obs.players.length, this.p.negotiation.minGain * 2);
    const { obs, legal, seat } = d;

    if (legal.respond.length) return this.answerOffer(e, d);

    const det = determinize(e.b, obs, d.rng);
    const cands: Candidate[] = [];
    if (legal.mustAct) {
      let bidValue = 0;
      const top = obs.stack[obs.stack.length - 1];
      if (top?.k === 'auction' && top.item.kind === 'deed') bidValue = this.helper.acquisitionValue(e, obs, top.item.space, seat);
      else if (top?.k === 'auction') bidValue = 120;
      cands.push(...decisionCandidates(e, obs, seat, legal, this.p.candidates, bidValue));
    } else {
      cands.push({ a: null, stand: true });
    }
    if (legal.frame === 'turn' && (legal.build.length || legal.unmortgage.length)) {
      cands.push(...managementCandidates(e, obs, seat, legal, this.p.candidates));
    }
    const proposal = this.proposal(e, d);
    if (proposal) cands.push({ a: proposal, stand: false });
    // The heuristic's own choice is always a candidate and is exempt from the
    // management margin: the network acts as a learned correction to a
    // reasonable default rather than having to rediscover building and
    // buying from nothing.
    let prior: Action | null = null;
    if (this.p.heuristicPrior) {
      prior = this.helper.act(d);
      if (prior && !cands.some((c) => sameAction(c.a, prior!))) cands.push({ a: prior, stand: prior.t === 'roll' || prior.t === 'endTurn' || prior.t === 'rollOrder' });
    }

    if (cands.length === 0) return legal.mustAct ? safeFallback(legal) : null;
    if (cands.length === 1) {
      const only = cands[0]!;
      if (only.stand) this.record(e, obs);
      else this.recordAfter(e, d.ctx, det, seat, only.a!);
      return only.a;
    }

    const standing = this.win(e, obs, seat);
    let best = -1;
    let bestV = -Infinity;
    const values: number[] = [];
    for (let k = 0; k < cands.length; k++) {
      const c = cands[k]!;
      let v: number;
      if (c.stand || !c.a) v = standing;
      else {
        const after = this.afterstate(d.ctx, det, seat, c.a);
        v = after ? this.win(e, observe(after, seat), seat) : -1;
        // Optional management must clear a margin over standing pat.
        if (isOptional(c.a) && !(prior && sameAction(c.a, prior))) v -= this.p.margin;
      }
      values.push(v);
      if (v > bestV) {
        bestV = v;
        best = k;
      }
    }
    if (this.p.epsilon > 0 && d.rng.float() < this.p.epsilon) best = d.rng.int(cands.length);
    const chosen = cands[best]!;
    if (chosen.stand || !chosen.a) this.record(e, obs);
    else this.recordAfter(e, d.ctx, det, seat, chosen.a);
    if (chosen.a?.t === 'propose') this.noteProposal(obs, chosen.a);
    return chosen.a;
  }

  private afterstate(ctx: EngineContext, det: GameState, seat: Seat, a: Action): GameState | null {
    const s = cloneState(det);
    try {
      apply(ctx, s, seat, a);
      return s;
    } catch {
      return null;
    }
  }

  private recordAfter(e: Econ, ctx: EngineContext, det: GameState, seat: Seat, a: Action): void {
    if (!this.p.record) return;
    const after = this.afterstate(ctx, det, seat, a);
    if (after) this.record(e, observe(after, seat));
  }

  private dealEval(e: Econ, obs: Observation, from: Seat, to: Seat, give: TradeSide, take: TradeSide) {
    const after = withTrade(obs, from, to, give, take);
    const before = this.value.probs(e, obs, from);
    const aft = this.value.probs(e, after, from);
    const slots = slotOrder(obs, from);
    const k = slots.indexOf(to);
    this.evaluations += 2;
    return { ours: aft[0]! - before[0]!, theirs: k >= 0 ? aft[k]! - before[k]! : 0 };
  }

  private answerOffer(e: Econ, d: DecisionContext): Action {
    const { obs, legal } = d;
    const id = legal.respond[0]!;
    const o = obs.offers.find((x) => x.id === id)!;
    if (!this.p.trade || !legal.acceptable.includes(id)) return { t: 'respond', offer: id, accept: false };
    const ev = this.dealEval(e, obs, o.to, o.from, o.take, o.give);
    const accept = acceptable(ev, this.p.negotiation, living(obs).length);
    if (!accept && this.p.cashCounters && legal.canPropose && legal.frame === 'turn') {
      const model = this.p.modelOpponents ? this.model?.get(o.from).acceptGain ?? 0 : 0;
      const counter = cashCounter(obs, o, (view, from, to, give, take) => this.dealEval(e, view, from, to, give, take), this.p.negotiation, this.helper.reserve(e, obs, o.to), model);
      if (counter) return counter;
    }
    return { t: 'respond', offer: id, accept };
  }

  private proposal(e: Econ, d: DecisionContext): Action | null {
    const { obs, legal, seat } = d;
    const top = obs.stack[obs.stack.length - 1];
    const ownPreRoll = legal.mustAct && top?.k === 'turn' && top.step === 'pre' && !top.rolled && obs.active === seat;
    if (!this.p.trade || !legal.canPropose || !ownPreRoll || this.proposedTurn === obs.turn) return null;
    this.proposedTurn = obs.turn;
    const reserve = this.helper.reserve(e, obs, seat);
    const cap = Math.max(0, (obs.players[seat]!.cash - reserve) * this.p.negotiation.cashShare);
    const r = bestDeal(
      e,
      obs,
      seat,
      (o, from, to, give, take) => this.dealEval(e, o, from, to, give, take),
      this.p.modelOpponents ? this.model : null,
      this.p.negotiation,
      cap,
      (to, key) => this.memory.blocked(key, obs.turn) || obs.offers.some((x) => x.from === seat && x.to === to),
    );
    if (!r) return null;
    return { t: 'propose', to: r.deal.to, give: r.deal.give, take: r.deal.take };
  }

  private noteProposal(obs: Observation, a: Extract<Action, { t: 'propose' }>): void {
    this.sentKeys.set(obs.nextOfferId, dealKey(a.to, a.give.spaces, a.take.spaces));
    this.model?.recordSent(obs.nextOfferId, a.to, this.p.negotiation.minGain * 2);
  }
}

function sameAction(a: Action | null, b: Action): boolean {
  return !!a && JSON.stringify(a) === JSON.stringify(b);
}

function isOptional(a: Action): boolean {
  return a.t === 'build' || a.t === 'unmortgage' || a.t === 'propose' || a.t === 'payJailFine' || a.t === 'useJailCard';
}
