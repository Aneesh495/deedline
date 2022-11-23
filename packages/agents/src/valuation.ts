// Deed valuation and whole-position value, from a seat observation.
//
// deedValue() prices a deed for one seat as a floor (its mortgage value),
// plus the discounted rent it earns as the board stands, plus a share of the
// development potential of its color set weighted by how close the seat is
// to completing that set. blockValue() prices denying an opponent its last
// missing street. positionValue() sums these ideas over a seat's holdings
// and subtracts a risk charge when its liquidity cannot cover a likely rent.

import type { Observation, Seat, StreetDef, TradeSide } from '@deedline/engine';
import { BANK, HOTEL_LEVEL, propertyDef } from '@deedline/engine';
import type { Econ } from './analysis/econ.ts';
import { MEAN_DICE, annuity, exposure, groupIncomeAt, horizon, liquidation, living, rentIf, rentNow } from './analysis/econ.ts';

export interface ValuationParams {
  horizonRounds: number;
  discount: number;
  completionWeight: number;
  blockWeight: number;
  developLevel: number;
  riskWeight: number;
}

export const DEFAULT_VALUATION: ValuationParams = {
  horizonRounds: 40,
  discount: 0.97,
  completionWeight: 0.35,
  blockWeight: 0.5,
  developLevel: 3,
  riskWeight: 0.5,
};

function opponents(obs: Observation, seat: Seat): number {
  return living(obs).filter((q) => q !== seat).length;
}

/** Discounted rent minus building cost of developing a whole set to `level`. */
export function setPotential(e: Econ, obs: Observation, group: string, seat: Seat, vp: ValuationParams): number {
  const members = e.b.groupStreets.get(group)!;
  const A = annuity(horizon(e, obs, vp.horizonRounds), vp.discount);
  const def = propertyDef(e.b, members[0]!) as StreetDef;
  const cost = def.houseCost * vp.developLevel * members.length;
  const gain = (groupIncomeAt(e, obs, group, seat, vp.developLevel) - groupIncomeAt(e, obs, group, seat, 0)) * A;
  return Math.max(0, gain - cost);
}

/** Value to `seat` of owning deed i, assuming it acquires it now. */
export function deedValue(e: Econ, obs: Observation, i: number, seat: Seat, vp: ValuationParams): number {
  const def = propertyDef(e.b, i);
  const A = annuity(horizon(e, obs, vp.horizonRounds), vp.discount);
  const opp = opponents(obs, seat);
  let v = def.mortgage + e.stay.perTurn[i]! * rentIf(e, obs, i, seat, 0) * opp * A;
  if (def.kind === 'street') {
    const members = e.b.groupStreets.get(def.group)!;
    let mine = 1;
    let theirs = 0;
    for (const j of members) {
      if (j === i) continue;
      const o = obs.props[j]!.owner;
      if (o === seat) mine++;
      else if (o !== BANK) theirs++;
    }
    const pot = setPotential(e, obs, def.group, seat, vp);
    const frac = mine / members.length;
    if (mine === members.length) v += pot;
    else if (theirs === 0) v += pot * vp.completionWeight * frac * frac;
    else v += pot * vp.completionWeight * 0.25 * frac;
  } else {
    // Transit and utilities: acquiring one raises the rent on those already held.
    const list = def.kind === 'transit' ? e.b.transit : e.b.utilities;
    const have = list.filter((j) => j !== i && obs.props[j]!.owner === seat);
    const c = have.length;
    let extra = 0;
    for (const j of have) {
      if (obs.props[j]!.mortgaged) continue;
      const dj = propertyDef(e.b, j);
      const before = dj.kind === 'transit' ? dj.rents[c - 1]! : dj.kind === 'utility' ? dj.multipliers[c - 1]! * MEAN_DICE : 0;
      const after = dj.kind === 'transit' ? dj.rents[c]! : dj.kind === 'utility' ? dj.multipliers[c]! * MEAN_DICE : 0;
      extra += e.stay.perTurn[j]! * (after - before);
    }
    v += extra * opp * A;
  }
  return v;
}

/** Value to `seat` of keeping deed i away from the opponent who would complete a set with it. */
export function blockValue(e: Econ, obs: Observation, i: number, seat: Seat, vp: ValuationParams): number {
  const def = propertyDef(e.b, i);
  if (def.kind !== 'street') return 0;
  const members = e.b.groupStreets.get(def.group)!;
  let best = 0;
  for (const q of living(obs)) {
    if (q === seat) continue;
    const others = members.filter((j) => j !== i);
    if (others.length && others.every((j) => obs.props[j]!.owner === q)) {
      best = Math.max(best, setPotential(e, obs, def.group, q, vp) * vp.blockWeight);
    }
  }
  return best;
}

/** Whole-position value of `seat` in money terms. */
export function positionValue(e: Econ, obs: Observation, seat: Seat, vp: ValuationParams): number {
  const p = obs.players[seat]!;
  if (p.bankrupt) return 0;
  const A = annuity(horizon(e, obs, vp.horizonRounds), vp.discount);
  const opp = opponents(obs, seat);
  let v = p.cash + p.cards.length * 30;
  const groupsSeen = new Set<string>();
  for (const i of e.b.properties) {
    const pr = obs.props[i]!;
    if (pr.owner !== seat) continue;
    const def = propertyDef(e.b, i);
    v += pr.mortgaged ? def.mortgage * 0.3 : def.mortgage;
    v += e.stay.perTurn[i]! * rentNow(e, obs, i) * opp * A;
    if (def.kind === 'street') {
      v += (pr.level * def.houseCost) / 2;
      groupsSeen.add(def.group);
    }
  }
  for (const g of groupsSeen) {
    const members = e.b.groupStreets.get(g)!;
    const mine = members.filter((j) => obs.props[j]!.owner === seat).length;
    const theirs = members.filter((j) => obs.props[j]!.owner !== seat && obs.props[j]!.owner !== BANK).length;
    const pot = setPotential(e, obs, g, seat, vp);
    if (mine === members.length) {
      const lv = Math.min(...members.map((j) => obs.props[j]!.level));
      if (lv < vp.developLevel && !members.some((j) => obs.props[j]!.mortgaged)) v += pot * 0.5 * (1 - lv / vp.developLevel);
    } else if (theirs === 0) {
      const frac = mine / members.length;
      v += pot * vp.completionWeight * frac * frac;
    }
  }
  const ex = exposure(e, obs, seat);
  const liq = liquidation(e, obs, seat);
  if (ex.worst > liq) v -= vp.riskWeight * (ex.worst - liq);
  v -= ex.expected * vp.riskWeight;
  return Math.max(1, v);
}

/** Copy an observation with a trade applied, for hypothetical evaluation. */
export function withTrade(obs: Observation, from: Seat, to: Seat, give: TradeSide, take: TradeSide): Observation {
  const o: Observation = {
    ...obs,
    players: obs.players.map((p) => ({ ...p, cards: p.cards.slice() })),
    props: obs.props.map((p) => (p ? { ...p } : null)),
  };
  const pf = o.players[from]!;
  const pt = o.players[to]!;
  pf.cash += take.cash - give.cash;
  pt.cash += give.cash - take.cash;
  for (const i of give.spaces) o.props[i]!.owner = to;
  for (const i of take.spaces) o.props[i]!.owner = from;
  for (const c of give.cards) {
    pf.cards.splice(pf.cards.indexOf(c), 1);
    pt.cards.push(c);
  }
  for (const c of take.cards) {
    pt.cards.splice(pt.cards.indexOf(c), 1);
    pf.cards.push(c);
  }
  return o;
}

/** Copy an observation with one deed changing owner and the price paid to the bank. */
export function withPurchase(obs: Observation, i: number, seat: Seat, price: number): Observation {
  const o: Observation = {
    ...obs,
    players: obs.players.map((p) => ({ ...p })),
    props: obs.props.map((p) => (p ? { ...p } : null)),
  };
  o.players[seat]!.cash -= price;
  o.props[i]!.owner = seat;
  return o;
}

export function levelCount(obs: Observation, e: Econ, seat: Seat): { houses: number; hotels: number } {
  let houses = 0;
  let hotels = 0;
  for (const i of e.b.streets) {
    const pr = obs.props[i]!;
    if (pr.owner !== seat) continue;
    if (pr.level === HOTEL_LEVEL) hotels++;
    else houses += pr.level;
  }
  return { houses, hotels };
}
