// Economic quantities computed from a seat observation.
//
// Units: money per round, where a round is one turn by every solvent
// player. Landing rates come from the exact Markov model. Income streams
// are valued as a discounted annuity over an estimated remaining horizon.
// Nothing here reads hidden state.

import type { BoardIndex, EngineContext, Observation, PropertyDef, Seat, StreetDef } from '@deedline/engine';
import { BANK, propertyDef } from '@deedline/engine';
import type { LandingModel } from './markov.ts';
import { landingModel } from './markov.ts';

/** Expected total of two dice. */
export const MEAN_DICE = 7;

export interface Econ {
  ctx: EngineContext;
  b: BoardIndex;
  stay: LandingModel;
  leave: LandingModel;
}

const econCache = new WeakMap<EngineContext, Econ>();

export function econ(ctx: EngineContext): Econ {
  let e = econCache.get(ctx);
  if (!e) {
    e = {
      ctx,
      b: ctx.b,
      stay: landingModel(ctx.b, 'stay', ctx.r.doublesLimit, ctx.r.jail.maxAttempts),
      leave: landingModel(ctx.b, 'leave', ctx.r.doublesLimit, ctx.r.jail.maxAttempts),
    };
    econCache.set(ctx, e);
  }
  return e;
}

export function living(obs: Observation): Seat[] {
  return obs.players.filter((p) => !p.bankrupt).map((p) => p.seat);
}

function countOwned(obs: Observation, list: readonly number[], seat: Seat): number {
  let n = 0;
  for (const i of list) if (obs.props[i]!.owner === seat) n++;
  return n;
}

export function ownsGroup(e: Econ, obs: Observation, seat: Seat, group: string): boolean {
  const list = e.b.groupStreets.get(group)!;
  return list.every((i) => obs.props[i]!.owner === seat);
}

/**
 * Rent a visitor would pay on space i for a hypothetical owner and level,
 * holding the rest of the board as observed. Utility rent uses the mean dice.
 */
export function rentIf(e: Econ, obs: Observation, i: number, owner: Seat, level: number, mortgaged = false): number {
  if (mortgaged) return 0;
  const def = propertyDef(e.b, i);
  switch (def.kind) {
    case 'street': {
      if (level > 0) return def.rents[level]!;
      const full = e.b.groupStreets.get(def.group)!.every((j) => j === i || obs.props[j]!.owner === owner);
      return def.rents[0] * (full ? e.ctx.r.rent.fullSetMultiplier : 1);
    }
    case 'transit': {
      const c = countOwned(obs, e.b.transit, owner) + (obs.props[i]!.owner === owner ? 0 : 1);
      return def.rents[c - 1]!;
    }
    case 'utility': {
      const c = countOwned(obs, e.b.utilities, owner) + (obs.props[i]!.owner === owner ? 0 : 1);
      return def.multipliers[c - 1]! * MEAN_DICE;
    }
  }
}

/** Current rent on space i as observed (0 if unowned or mortgaged). */
export function rentNow(e: Econ, obs: Observation, i: number): number {
  const pr = obs.props[i]!;
  if (pr.owner === BANK || pr.mortgaged) return 0;
  return rentIf(e, obs, i, pr.owner, pr.level);
}

/** Expected rent income per round for a seat: landing rate x rent x opponents. */
export function incomePerRound(e: Econ, obs: Observation, seat: Seat): number {
  const opp = living(obs).filter((q) => q !== seat).length;
  let v = 0;
  for (const i of e.b.properties) {
    if (obs.props[i]!.owner !== seat) continue;
    v += e.stay.perTurn[i]! * rentNow(e, obs, i);
  }
  return v * opp;
}

/** Expected rent paid during the seat's next turn, and the largest likely single rent. */
export function exposure(e: Econ, obs: Observation, seat: Seat): { expected: number; worst: number } {
  const p = obs.players[seat]!;
  const land = p.inJail ? e.stay.fromJail[Math.min(p.jailAttempts, e.stay.fromJail.length - 1)]! : e.stay.fromFree[p.pos]!;
  let expected = 0;
  let worst = 0;
  for (const i of e.b.properties) {
    const pr = obs.props[i]!;
    if (pr.owner === BANK || pr.owner === seat || pr.mortgaged) continue;
    const r = rentNow(e, obs, i);
    const pl = land[i]!;
    expected += pl * r;
    if (pl > 0.02 && r > worst) worst = r;
  }
  for (let i = 0; i < e.b.size; i++) {
    const sp = e.b.config.spaces[i]!;
    if (sp.kind === 'tax') expected += land[i]! * sp.amount;
  }
  return { expected, worst };
}

export function liquidation(e: Econ, obs: Observation, seat: Seat): number {
  let v = obs.players[seat]!.cash;
  for (const i of e.b.properties) {
    const pr = obs.props[i]!;
    if (pr.owner !== seat) continue;
    const def = propertyDef(e.b, i);
    if (def.kind === 'street') v += (pr.level * def.houseCost) / 2;
    if (!pr.mortgaged) v += def.mortgage;
  }
  return v;
}

export function netWorthObs(e: Econ, obs: Observation, seat: Seat): number {
  const p = obs.players[seat]!;
  if (p.bankrupt) return 0;
  let v = p.cash;
  for (const i of e.b.properties) {
    const pr = obs.props[i]!;
    if (pr.owner !== seat) continue;
    const def = propertyDef(e.b, i);
    v += pr.mortgaged ? def.price - def.unmortgage : def.price;
    if (def.kind === 'street') v += pr.level * def.houseCost;
  }
  return v;
}

export function annuity(rounds: number, discount: number): number {
  if (discount >= 1) return rounds;
  return (1 - Math.pow(discount, rounds)) / (1 - discount);
}

/**
 * Remaining-horizon estimate in rounds. Early games have most deeds unowned
 * and few buildings; the horizon shrinks as the board develops and players
 * fall away.
 */
export function horizon(e: Econ, obs: Observation, base: number): number {
  const owned = e.b.properties.filter((i) => obs.props[i]!.owner !== BANK).length / e.b.properties.length;
  const built = (e.ctx.r.stock.houses - obs.bank.houses) / e.ctx.r.stock.houses;
  const alive = living(obs).length;
  return Math.max(8, base * (1.2 - 0.3 * owned - 0.4 * built) * (0.6 + alive / 10));
}

export function isStreet(d: PropertyDef): d is StreetDef {
  return d.kind === 'street';
}

/** Marginal rent gain from adding one level on street i, per round. */
export function buildGain(e: Econ, obs: Observation, i: number, seat: Seat): number {
  const pr = obs.props[i]!;
  const def = propertyDef(e.b, i) as StreetDef;
  const now = pr.level === 0 ? rentIf(e, obs, i, seat, 0) : def.rents[pr.level]!;
  const next = def.rents[Math.min(5, pr.level + 1)]!;
  const opp = living(obs).filter((q) => q !== seat).length;
  return e.stay.perTurn[i]! * (next - now) * opp;
}

/** Rent income per round of a whole group at a given uniform level. */
export function groupIncomeAt(e: Econ, obs: Observation, group: string, seat: Seat, level: number): number {
  const opp = living(obs).filter((q) => q !== seat).length;
  let v = 0;
  for (const i of e.b.groupStreets.get(group)!) {
    const def = propertyDef(e.b, i) as StreetDef;
    const r = level === 0 ? def.rents[0] * e.ctx.r.rent.fullSetMultiplier : def.rents[level]!;
    v += e.stay.perTurn[i]! * r;
  }
  return v * opp;
}
