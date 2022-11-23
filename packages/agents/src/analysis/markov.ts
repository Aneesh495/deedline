// Exact landing frequencies under dice, doubles, jail and card movement.
//
// The chain is over turn-start states: a free player on space p, or a
// jailed player with k failed attempts. One turn is expanded roll by roll
// (doubles roll again, the third doubles goes to jail), every landing is
// counted, and card movement is applied with each card equally likely. Two
// jail policies are modeled: leave at once (pay or use a card) and stay as
// long as allowed (roll for doubles). The long-run landing rate per turn is
// the stationary distribution of the turn chain weighted by the expected
// landings of a turn from each state.
//
// Approximation: card draws are treated as uniform and independent, while
// the real decks cycle. Over many turns the cycle visits every card equally
// often, so long-run rates agree; short-run card counting is ignored.

import type { BoardIndex, CardEffect } from '@deedline/engine';
import { nearestAhead } from '@deedline/engine';

export type JailPolicy = 'leave' | 'stay';

interface Outcome {
  p: number;
  pos: number;
  jailed: boolean;
}

export interface LandingModel {
  boardHash: string;
  policy: JailPolicy;
  size: number;
  /** Expected landings on each space per player turn, long run. */
  perTurn: Float64Array;
  /** expectedLandings[i][j]: landings on j during one turn that starts free on i. */
  fromFree: Float64Array[];
  /** Same for a turn that starts in jail with k failed attempts, k = 0..2. */
  fromJail: Float64Array[];
  /** Probability that a turn starting free on i ends in jail. */
  jailRisk: Float64Array;
}

const DICE: { a: number; b: number; p: number }[] = [];
for (let a = 1; a <= 6; a++) for (let b = 1; b <= 6; b++) DICE.push({ a, b, p: 1 / 36 });

function resolveSpace(b: BoardIndex, pos: number, landings: Float64Array, weight: number, depth: number): Outcome[] {
  const sp = b.config.spaces[pos]!;
  if (sp.kind === 'goToJail') return [{ p: 1, pos: b.jail, jailed: true }];
  if (sp.kind !== 'deck' || depth > 3) return [{ p: 1, pos, jailed: false }];
  const cards = b.config.decks[sp.deck].cards;
  const out: Outcome[] = [];
  const pc = 1 / cards.length;
  for (const c of cards) {
    const e: CardEffect = c.effect;
    let target = -1;
    switch (e.type) {
      case 'advanceTo':
        target = b.keyToIndex.get(e.target)!;
        break;
      case 'advanceToNearest':
        target = nearestAhead(b, pos, e.kind);
        break;
      case 'moveBack':
        target = (pos - e.steps + b.size) % b.size;
        break;
      case 'goToJail':
        out.push({ p: pc, pos: b.jail, jailed: true });
        continue;
      default:
        out.push({ p: pc, pos, jailed: false });
        continue;
    }
    landings[target]! += weight * pc;
    for (const o of resolveSpace(b, target, landings, weight * pc, depth + 1)) out.push({ p: pc * o.p, pos: o.pos, jailed: o.jailed });
  }
  return out;
}

/**
 * Expand one turn from a free start. Returns end-of-turn distribution over
 * (position, jailed) and adds expected landings into `landings`.
 */
function freeTurn(b: BoardIndex, start: number, doublesLimit: number, landings: Float64Array, startDoubles = 0): Map<string, number> {
  const end = new Map<string, number>();
  const add = (pos: number, jailed: boolean, p: number) => {
    const k = `${jailed ? 'J' : 'F'}${pos}`;
    end.set(k, (end.get(k) ?? 0) + p);
  };
  let frontier: { pos: number; d: number; p: number }[] = [{ pos: start, d: startDoubles, p: 1 }];
  while (frontier.length) {
    const next: { pos: number; d: number; p: number }[] = [];
    for (const st of frontier) {
      for (const { a, b: bb, p } of DICE) {
        const w = st.p * p;
        const dbl = a === bb;
        if (dbl && st.d + 1 >= doublesLimit) {
          add(b.jail, true, w);
          continue;
        }
        const q = (st.pos + a + bb) % b.size;
        landings[q]! += w;
        for (const o of resolveSpace(b, q, landings, w, 0)) {
          if (o.jailed) add(b.jail, true, w * o.p);
          else if (dbl) next.push({ pos: o.pos, d: st.d + 1, p: w * o.p });
          else add(o.pos, false, w * o.p);
        }
      }
    }
    frontier = next;
  }
  return end;
}

function jailTurn(b: BoardIndex, attempts: number, maxAttempts: number, doublesLimit: number, policy: JailPolicy, landings: Float64Array): Map<string, number> {
  if (policy === 'leave') return freeTurn(b, b.jail, doublesLimit, landings);
  const end = new Map<string, number>();
  const add = (k: string, p: number) => end.set(k, (end.get(k) ?? 0) + p);
  for (const { a, b: bb, p } of DICE) {
    const dbl = a === bb;
    if (!dbl && attempts + 1 < maxAttempts) {
      add(`J${b.jail}:${attempts + 1}`, p);
      continue;
    }
    // Doubles release, or the forced fine after the last failed attempt:
    // move by this roll, no extra roll.
    const q = (b.jail + a + bb) % b.size;
    landings[q]! += p;
    for (const o of resolveSpace(b, q, landings, p, 0)) add(o.jailed ? `J${b.jail}` : `F${o.pos}`, p * o.p);
  }
  return end;
}

const cache = new Map<string, LandingModel>();

export function landingModel(b: BoardIndex, policy: JailPolicy = 'stay', doublesLimit = 3, maxAttempts = 3): LandingModel {
  const key = `${b.hash}:${policy}:${doublesLimit}:${maxAttempts}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const n = b.size;
  // Turn-start states: F0..F(n-1), then J0, J1, J2 (failed attempts).
  const S = n + maxAttempts;
  const idx = (k: string): number => {
    if (k[0] === 'F') return Number(k.slice(1));
    const [, att] = k.slice(1).split(':');
    return n + (att === undefined ? 0 : Number(att));
  };
  const trans: Float64Array[] = [];
  const lands: Float64Array[] = [];
  const jailRisk = new Float64Array(n);
  for (let s = 0; s < S; s++) {
    const L = new Float64Array(n);
    const end = s < n ? freeTurn(b, s, doublesLimit, L) : jailTurn(b, s - n, maxAttempts, doublesLimit, policy, L);
    const row = new Float64Array(S);
    for (const [k, p] of end) row[idx(k)]! += p;
    if (s < n) jailRisk[s] = row[n]!;
    trans.push(row);
    lands.push(L);
  }
  // Stationary distribution by power iteration.
  let pi = new Float64Array(S).fill(1 / S);
  for (let it = 0; it < 2000; it++) {
    const nx = new Float64Array(S);
    for (let s = 0; s < S; s++) {
      const w = pi[s]!;
      if (w === 0) continue;
      const row = trans[s]!;
      for (let t = 0; t < S; t++) nx[t]! += w * row[t]!;
    }
    let diff = 0;
    for (let t = 0; t < S; t++) diff += Math.abs(nx[t]! - pi[t]!);
    pi = nx;
    if (diff < 1e-13) break;
  }
  const perTurn = new Float64Array(n);
  for (let s = 0; s < S; s++) for (let j = 0; j < n; j++) perTurn[j]! += pi[s]! * lands[s]![j]!;
  const model: LandingModel = {
    boardHash: b.hash,
    policy,
    size: n,
    perTurn,
    fromFree: lands.slice(0, n),
    fromJail: lands.slice(n),
    jailRisk,
  };
  cache.set(key, model);
  return model;
}
