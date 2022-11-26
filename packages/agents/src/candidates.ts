// Candidate commands for evaluation-based agents (search and learned).
//
// The legal action space is large (bid amounts, building orders, trades),
// so evaluation agents choose among a short list built here. Progress
// commands with a random outcome (roll, end turn) are marked so the agent
// can value them as "the position as it stands" instead of simulating dice.
// Every candidate is a legal command at the time it is generated.

import type { Action, LegalSet, Observation, Seat, StreetDef } from '@deedline/engine';
import { propertyDef } from '@deedline/engine';
import type { Econ } from './analysis/econ.ts';
import { buildGain } from './analysis/econ.ts';

export interface Candidate {
  /** null means "take no optional action". */
  a: Action | null;
  /** True when the outcome is random or the command only passes control. */
  stand: boolean;
}

export interface CandidateOptions {
  maxBuilds: number;
  maxUnmortgage: number;
  /** Bid ladder as fractions of a value estimate supplied by the caller. */
  bidFractions: number[];
}

export const DEFAULT_CANDIDATES: CandidateOptions = { maxBuilds: 4, maxUnmortgage: 2, bidFractions: [0.6, 0.85, 1.0, 1.2] };

function simple(legal: LegalSet, t: Action['t']): Action | undefined {
  return legal.simple.find((a) => a.t === t);
}

/** Management candidates on a turn frame: best builds by rent gain per cost, cheapest lifts. */
export function managementCandidates(e: Econ, obs: Observation, seat: Seat, legal: LegalSet, opt: CandidateOptions): Candidate[] {
  const out: Candidate[] = [];
  const builds = legal.build
    .map((i) => ({ i, roi: buildGain(e, obs, i, seat) / (propertyDef(e.b, i) as StreetDef).houseCost }))
    .sort((a, b) => b.roi - a.roi)
    .slice(0, opt.maxBuilds);
  for (const b of builds) out.push({ a: { t: 'build', space: b.i }, stand: false });
  const lifts = legal.unmortgage
    .map((i) => ({ i, c: propertyDef(e.b, i).unmortgage }))
    .sort((a, b) => a.c - b.c)
    .slice(0, opt.maxUnmortgage);
  for (const l of lifts) out.push({ a: { t: 'unmortgage', space: l.i }, stand: false });
  return out;
}

/**
 * Required-decision candidates. `bidValue` is the caller's estimate of what
 * the auctioned item is worth to it, used to place the bid ladder.
 */
export function decisionCandidates(e: Econ, obs: Observation, seat: Seat, legal: LegalSet, opt: CandidateOptions, bidValue: number): Candidate[] {
  const out: Candidate[] = [];
  switch (legal.frame) {
    case 'orderRoll':
      out.push({ a: simple(legal, 'rollOrder') ?? null, stand: true });
      break;
    case 'turn': {
      const roll = simple(legal, 'roll');
      const end = simple(legal, 'endTurn');
      if (roll) out.push({ a: roll, stand: true });
      if (end) out.push({ a: end, stand: true });
      const fine = simple(legal, 'payJailFine');
      const card = simple(legal, 'useJailCard');
      if (card) out.push({ a: card, stand: false });
      else if (fine) out.push({ a: fine, stand: false });
      break;
    }
    case 'buy':
      for (const t of ['buy', 'decline'] as const) {
        const a = simple(legal, t);
        if (a) out.push({ a, stand: false });
      }
      break;
    case 'auction': {
      const pass = simple(legal, 'pass');
      if (pass) out.push({ a: pass, stand: false });
      if (legal.bid) {
        const seen = new Set<number>();
        const add = (amt: number) => {
          const v = Math.max(legal.bid!.min, Math.min(legal.bid!.max, Math.floor(amt)));
          if (!seen.has(v)) {
            seen.add(v);
            out.push({ a: { t: 'bid', amount: v }, stand: false });
          }
        };
        add(legal.bid.min);
        for (const f of opt.bidFractions) if (bidValue * f >= legal.bid.min) add(bidValue * f);
      }
      break;
    }
    case 'debt': {
      const pay = simple(legal, 'payDebt');
      if (pay) {
        out.push({ a: pay, stand: false });
        break;
      }
      const br = simple(legal, 'bankrupt');
      if (br) out.push({ a: br, stand: false });
      for (const i of legal.mortgage) out.push({ a: { t: 'mortgage', space: i }, stand: false });
      for (const i of legal.sell) out.push({ a: { t: 'sell', space: i }, stand: false });
      for (const g of legal.sellGroups) out.push({ a: { t: 'sellGroup', group: g.group, levels: new Array<number>(g.size).fill(0) }, stand: false });
      break;
    }
    case 'shortage':
      if (legal.declare) {
        const { min, max } = legal.declare;
        for (const c of new Set([min, Math.round((min + max) / 2), max])) out.push({ a: { t: 'declare', count: c }, stand: false });
      }
      break;
    case 'place':
      for (const i of legal.place) out.push({ a: { t: 'place', space: i }, stand: false });
      break;
    case 'transferFee':
      if (legal.fee.length) {
        out.push({ a: { t: 'feeChoice', space: legal.fee[0]!, unmortgage: false }, stand: false });
        const lift = propertyDef(e.b, legal.fee[0]!).unmortgage;
        if (obs.players[seat]!.cash >= lift) out.push({ a: { t: 'feeChoice', space: legal.fee[0]!, unmortgage: true }, stand: false });
      }
      break;
    default:
      break;
  }
  return out;
}
