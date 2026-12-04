// Determinized Monte Carlo search.
//
// For a key decision the agent lists candidates, samples full states that
// agree with its observation (random order for unseen cards, a fresh dice
// stream), and plays each candidate forward for a fixed number of turns with
// a fast rollout policy for every seat. Candidates share the same sampled
// worlds (common random numbers), which removes most of the variance in
// their comparison. Sequential halving spends the rollout budget: each round
// gives the survivors equal rollouts and drops the worse half. The leaf
// score is a win probability: 1 or 0 for finished games, otherwise either
// the value network (when one is supplied) or a share of position value.
//
// Non-key decisions (rolling, ending the turn, routine payments) are passed
// to the heuristic so the budget goes where choices matter.

import type { Action, EngineContext, GameEvent, GameState, Seat, StreetDef } from '@deedline/engine';
import { Rng, apply, cloneState, decisionSeats, isOver, legalSet, observe, propertyDef } from '@deedline/engine';
import type { Agent, DecisionContext } from './agent.ts';
import { safeFallback } from './agent.ts';
import type { Econ } from './analysis/econ.ts';
import { econ, living } from './analysis/econ.ts';
import type { Candidate } from './candidates.ts';
import { DEFAULT_CANDIDATES, decisionCandidates, managementCandidates } from './candidates.ts';
import { determinize } from './determinize.ts';
import { DEFAULT_HEURISTIC, HeuristicAgent, mergeParams } from './heuristic.ts';
import type { ValueModel } from './learned/value.ts';
import { positionValue } from './valuation.ts';

export interface SearchParams {
  /** Total rollouts per key decision. */
  rollouts: number;
  /** Rollout length in turns. */
  horizonTurns: number;
  /** Exponent applied to position values when forming win shares. */
  shareExponent: number;
  cashCounters: boolean;
}

export const DEFAULT_SEARCH: SearchParams = { rollouts: 24, horizonTurns: 12, shareExponent: 2, cashCounters: false };

/**
 * Fast rollout policy over full states. Deliberately simple: buy when
 * comfortable, bid up to most of the list price, build when rich, raise
 * cash by the first legal step.
 */
export function rolloutStep(ctx: EngineContext, s: GameState, seat: Seat): Action {
  const L = legalSet(ctx, s, seat);
  const has = (t: Action['t']) => L.simple.find((a) => a.t === t);
  const p = s.players[seat]!;
  switch (L.frame) {
    case 'turn': {
      if (L.build.length && p.cash > 450) {
        let best = L.build[0]!;
        let bestCost = Infinity;
        for (const i of L.build) {
          const c = (propertyDef(ctx.b, i) as StreetDef).houseCost;
          if (c < bestCost) {
            bestCost = c;
            best = i;
          }
        }
        if (p.cash - bestCost > 300) return { t: 'build', space: best };
      }
      if (has('payJailFine') && s.turn < 60) return has('payJailFine')!;
      return has('roll') ?? has('endTurn') ?? safeFallback(L)!;
    }
    case 'buy': {
      const f = s.stack[s.stack.length - 1] as Extract<GameState['stack'][number], { k: 'buy' }>;
      const price = propertyDef(ctx.b, f.space).price;
      return p.cash - price >= 150 ? { t: 'buy' } : { t: 'decline' };
    }
    case 'auction': {
      const f = s.stack[s.stack.length - 1] as Extract<GameState['stack'][number], { k: 'auction' }>;
      if (!L.bid) return { t: 'pass' };
      const cap = f.item.kind === 'deed' ? propertyDef(ctx.b, f.item.space).price * 0.8 : 60;
      return L.bid.min <= cap && p.cash - L.bid.min > 150 ? { t: 'bid', amount: L.bid.min } : { t: 'pass' };
    }
    default:
      return safeFallback(L)!;
  }
}

/** Play a state forward for `turns` turns with the rollout policy. */
export function rollout(ctx: EngineContext, s: GameState, turns: number): void {
  const stop = s.turn + turns;
  let guard = 0;
  while (!isOver(s) && s.turn < stop && guard++ < 4000) {
    const seat = decisionSeats(s)[0];
    if (seat === undefined) break;
    apply(ctx, s, seat, rolloutStep(ctx, s, seat));
  }
}

export class SearchAgent implements Agent {
  readonly id: string;
  readonly kind = 'search';
  readonly p: SearchParams;
  readonly value: ValueModel | null;
  private helper: HeuristicAgent;
  rolloutsRun = 0;

  constructor(id = 'search', params: Partial<SearchParams> = {}, value: ValueModel | null = null) {
    this.id = id;
    this.p = { ...DEFAULT_SEARCH, ...params };
    this.value = value;
    this.helper = new HeuristicAgent(`${id}-helper`, mergeParams(DEFAULT_HEURISTIC, { cashCounters: this.p.cashCounters }));
  }

  reset(seat: Seat, players: number): void {
    this.helper.reset(seat);
    void players;
  }

  notify(events: GameEvent[]): void {
    this.helper.notify(events);
  }

  private leaf(e: Econ, s: GameState, seat: Seat): number {
    if (s.status === 'finished') return s.winner === seat ? 1 : 0;
    const obs = observe(s, seat);
    if (this.value) return this.value.probs(e, obs, seat)[0]!;
    const vp = DEFAULT_HEURISTIC.valuation;
    let mine = 0;
    let total = 0;
    for (const q of living(obs)) {
      const v = Math.pow(positionValue(e, obs, q, vp), this.p.shareExponent);
      total += v;
      if (q === seat) mine = v;
    }
    return total > 0 ? mine / total : 0;
  }

  private keyCandidates(e: Econ, d: DecisionContext): Candidate[] {
    const { obs, legal, seat } = d;
    const top = obs.stack[obs.stack.length - 1];
    let bidValue = 0;
    if (top?.k === 'auction' && top.item.kind === 'deed') bidValue = this.helper.acquisitionValue(e, obs, top.item.space, seat);
    const c = decisionCandidates(e, obs, seat, legal, DEFAULT_CANDIDATES, bidValue);
    if (legal.frame === 'turn' && legal.mustAct) c.push(...managementCandidates(e, obs, seat, legal, { ...DEFAULT_CANDIDATES, maxBuilds: 2, maxUnmortgage: 1 }));
    return c;
  }

  act(d: DecisionContext): Action | null {
    const { legal } = d;
    const keyFrame = legal.frame === 'buy' || legal.frame === 'auction' || legal.frame === 'shortage' || (legal.frame === 'turn' && legal.mustAct && legal.build.length > 0);
    if (!keyFrame || !legal.mustAct || legal.respond.length) return this.helper.act(d);
    const e = econ(d.ctx);
    const cands = this.keyCandidates(e, d);
    if (cands.length <= 1) return cands[0]?.a ?? this.helper.act(d);
    return this.halving(e, d, cands);
  }

  private halving(e: Econ, d: DecisionContext, cands: Candidate[]): Action | null {
    const { obs, seat, ctx } = d;
    let alive = cands.map((c, k) => ({ c, k, sum: 0, n: 0 }));
    const rounds = Math.max(1, Math.ceil(Math.log2(cands.length)));
    const perRound = Math.max(1, Math.floor(this.p.rollouts / rounds));
    for (let r = 0; r < rounds && alive.length > 1; r++) {
      const each = Math.max(1, Math.floor(perRound / alive.length));
      for (let j = 0; j < each; j++) {
        // One sampled world per index, shared by every surviving candidate.
        const seed = d.rng.u32();
        const base = determinize(e.b, obs, new Rng(`w:${seed}`));
        for (const a of alive) {
          const s = cloneState(base);
          if (a.c.a && !a.c.stand) {
            try {
              apply(ctx, s, seat, a.c.a);
            } catch {
              a.sum -= 1;
              a.n += 1;
              continue;
            }
          }
          rollout(ctx, s, this.p.horizonTurns);
          this.rolloutsRun++;
          a.sum += this.leaf(e, s, seat);
          a.n += 1;
        }
      }
      alive.sort((x, y) => y.sum / y.n - x.sum / x.n);
      alive = alive.slice(0, Math.max(1, Math.ceil(alive.length / 2)));
    }
    return alive[0]!.c.a;
  }
}
