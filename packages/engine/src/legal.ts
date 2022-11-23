// Command validation and legal action extraction.
//
// validate() is the single source of truth for whether a seat may issue a
// command right now. legalSet() enumerates the finite parts of the action
// space by asking validate() about every candidate, so the UI, the bots and
// the server can never disagree about legality. An independent oracle in
// packages/oracle re-derives the same answers from the rules text and is
// compared against this module in differential tests.

import { propertyDef, spaceDef } from './board.ts';
import type { RuleViolation } from './errors.ts';
import { violation } from './errors.ts';
import {
  affordableCapacity,
  checkBuild,
  checkMortgage,
  checkSell,
  checkSellGroup,
  checkUnmortgage,
  groupHasBuildings,
  liquidationValue,
  placeableSpaces,
} from './economy.ts';
import type { EngineContext } from './state.ts';
import { isOver, top } from './state.ts';
import { checkOfferShape, checkSideAssets, offerStillValid } from './trade.ts';
import type { Action, Frame, FrameKind, GameState, Money, Seat, SpaceIdx, TradeSide } from './types.ts';
import { BANK } from './types.ts';

export type ManagementMode = 'full' | 'raise' | 'none';

/**
 * Which property-management commands a seat may issue at the current frame.
 * 'full' allows spending (build, lift mortgage); 'raise' only allows raising
 * cash (sell buildings, mortgage) for a seat that faces a payment or bid.
 */
export function managementMode(s: GameState, seat: Seat): ManagementMode {
  const f = top(s);
  const p = s.players[seat];
  if (!f || !p || p.bankrupt || s.status !== 'playing') return 'none';
  switch (f.k) {
    case 'turn':
      return 'full';
    case 'debt':
      return f.debtor === seat ? 'raise' : 'none';
    case 'buy':
      return f.seat === seat ? 'raise' : 'none';
    case 'auction':
      return f.bidders.includes(seat) ? 'raise' : 'none';
    case 'transferFee':
      return f.seat === seat ? 'raise' : 'none';
    default:
      return 'none';
  }
}

/** Seats the engine is waiting on before it can advance. */
export function decisionSeats(s: GameState): Seat[] {
  if (isOver(s)) return [];
  const f = top(s);
  if (!f) return [];
  switch (f.k) {
    case 'orderRoll':
      return f.contenders.filter((_, i) => f.rolls[i] === null);
    case 'turn':
      return [s.active];
    case 'buy':
      return [f.seat];
    case 'auction':
      return auctionPending(f);
    case 'debt':
      return [f.debtor];
    case 'shortage':
      return f.eligible.filter((_, i) => f.declared[i] === null);
    case 'place':
      return [f.seat];
    case 'transferFee':
      return [f.seat];
    default:
      return [];
  }
}

/** Bidders who have neither passed at the current price nor hold the lead. */
export function auctionPending(f: Extract<Frame, { k: 'auction' }>): Seat[] {
  return f.bidders.filter((b) => b !== f.leader && !f.passed.includes(b));
}

export function nextBidMinimum(ctx: EngineContext, f: Extract<Frame, { k: 'auction' }>): Money {
  const rules = f.reason === 'shortage' ? ctx.r.shortage : ctx.r.auction;
  const opening = f.reason === 'shortage' ? ctx.r.shortage.openingBid : ctx.r.auction.openingBid;
  return f.leader === BANK ? opening : f.high + rules.increment;
}

function tradeWindow(s: GameState): 'open' | 'debt' | 'none' {
  const f = top(s);
  if (!f || s.status !== 'playing') return 'none';
  if (f.k === 'turn') return 'open';
  if (f.k === 'debt') return 'debt';
  return 'none';
}

function mgmtCheck(s: GameState, seat: Seat, need: 'full' | 'raise'): RuleViolation | null {
  const mode = managementMode(s, seat);
  if (mode === 'none' || (need === 'full' && mode !== 'full')) return violation('wrongPhase');
  if (s.players[seat]!.mgmt >= s.options.managementCap) return violation('managementLimit');
  return null;
}

function isSide(x: unknown): x is TradeSide {
  return !!x && typeof x === 'object' && 'cash' in x && 'spaces' in x && 'cards' in x;
}

export function validate(ctx: EngineContext, s: GameState, seat: Seat, a: Action): RuleViolation | null {
  if (isOver(s)) return violation('gameOver');
  const p = s.players[seat];
  if (!Number.isInteger(seat) || !p) return violation('notYourDecision');
  if (p.bankrupt) return violation('bankruptSeat', { seat });
  if (!a || typeof a !== 'object' || typeof (a as { t?: unknown }).t !== 'string') return violation('unknownAction');
  const f = top(s);
  if (!f) return violation('wrongPhase');

  switch (a.t) {
    case 'rollOrder': {
      if (f.k !== 'orderRoll') return violation('wrongPhase');
      const i = f.contenders.indexOf(seat);
      if (i < 0 || f.rolls[i] !== null) return violation('notYourDecision');
      return null;
    }
    case 'roll':
      if (f.k !== 'turn') return violation('wrongPhase');
      if (s.active !== seat) return violation('notYourDecision');
      if (f.step !== 'pre') return violation('alreadyRolled');
      return null;
    case 'payJailFine':
    case 'useJailCard':
      if (f.k !== 'turn') return violation('wrongPhase');
      if (s.active !== seat) return violation('notYourDecision');
      if (!p.inJail) return violation('notInJail');
      if (f.rolled || f.step !== 'pre') return violation('alreadyRolled');
      if (a.t === 'payJailFine' && p.cash < ctx.r.jail.fine) return violation('insufficientCash', { need: ctx.r.jail.fine - p.cash });
      if (a.t === 'useJailCard' && p.cards.length === 0) return violation('noJailCard');
      return null;
    case 'buy': {
      if (f.k !== 'buy') return violation('wrongPhase');
      if (f.seat !== seat) return violation('notYourDecision');
      const price = propertyDef(ctx.b, f.space).price;
      if (p.cash < price) return violation('insufficientCash', { need: price - p.cash });
      return null;
    }
    case 'decline':
      if (f.k !== 'buy') return violation('wrongPhase');
      if (f.seat !== seat) return violation('notYourDecision');
      return null;
    case 'bid': {
      if (f.k !== 'auction') return violation('wrongPhase');
      if (!f.bidders.includes(seat)) return violation('notBidder');
      if (f.leader === seat) return violation('alreadyLeading');
      if (!Number.isSafeInteger(a.amount)) return violation('badParameter', { amount: String(a.amount) });
      const min = nextBidMinimum(ctx, f);
      if (a.amount < min) return violation('bidTooLow', { min });
      if (ctx.r.auction.bidsLimitedToCash && a.amount > p.cash) return violation('bidAboveCash', { cash: p.cash });
      return null;
    }
    case 'pass':
      if (f.k !== 'auction') return violation('wrongPhase');
      if (!f.bidders.includes(seat)) return violation('notBidder');
      if (f.leader === seat) return violation('alreadyLeading');
      if (f.passed.includes(seat)) return violation('alreadyPassed');
      return null;
    case 'build':
      return mgmtCheck(s, seat, 'full') ?? spaceCheck(ctx, a.space) ?? checkBuild(ctx, s, seat, a.space);
    case 'sell':
      return mgmtCheck(s, seat, 'raise') ?? spaceCheck(ctx, a.space) ?? checkSell(ctx, s, seat, a.space);
    case 'sellGroup':
      return mgmtCheck(s, seat, 'raise') ?? checkSellGroup(ctx, s, seat, String(a.group), a.levels);
    case 'mortgage':
      return mgmtCheck(s, seat, 'raise') ?? spaceCheck(ctx, a.space) ?? checkMortgage(ctx, s, seat, a.space);
    case 'unmortgage':
      return mgmtCheck(s, seat, 'full') ?? spaceCheck(ctx, a.space) ?? checkUnmortgage(ctx, s, seat, a.space);
    case 'propose':
      return validatePropose(ctx, s, seat, a);
    case 'respond': {
      const o = s.offers.find((x) => x.id === a.offer);
      if (!o) return violation('offerUnknown', { offer: String(a.offer) });
      if (o.to !== seat) return violation('offerNotYours');
      const w = tradeWindow(s);
      if (w === 'none') return violation('wrongPhase');
      if (w === 'debt' && a.accept) {
        const d = f as Extract<Frame, { k: 'debt' }>;
        if (o.from !== d.debtor && o.to !== d.debtor) return violation('offerDuringDebt');
      }
      if (a.accept && !offerStillValid(ctx, s, o)) return violation('offerStale');
      return null;
    }
    case 'cancelOffer': {
      const o = s.offers.find((x) => x.id === a.offer);
      if (!o) return violation('offerUnknown', { offer: String(a.offer) });
      if (o.from !== seat) return violation('offerNotYours');
      return null;
    }
    case 'declare': {
      if (f.k !== 'shortage') return violation('wrongPhase');
      const i = f.eligible.indexOf(seat);
      if (i < 0 || f.declared[i] !== null) return violation('notYourDecision');
      if (!Number.isInteger(a.count)) return violation('badParameter', { count: String(a.count) });
      const max = affordableCapacity(ctx, s, seat, f.type);
      const min = seat === f.requester ? 1 : 0;
      if (a.count < min || a.count > Math.max(min, max)) return violation('declareRange', { min, max: Math.max(min, max) });
      return null;
    }
    case 'place':
      if (f.k !== 'place') return violation('wrongPhase');
      if (f.seat !== seat) return violation('notYourDecision');
      if (!placeableSpaces(ctx, s, seat, f.type).includes(a.space)) return violation('placeIllegal', { space: a.space });
      return null;
    case 'feeChoice': {
      if (f.k !== 'transferFee') return violation('wrongPhase');
      if (f.seat !== seat) return violation('notYourDecision');
      if (!f.spaces.includes(a.space)) return violation('feeUnknown', { space: a.space });
      if (a.unmortgage) {
        const cost = propertyDef(ctx.b, a.space).unmortgage;
        if (p.cash < cost) return violation('insufficientCash', { need: cost - p.cash });
      }
      return null;
    }
    case 'payDebt':
      if (f.k !== 'debt') return violation('wrongPhase');
      if (f.debtor !== seat) return violation('notYourDecision');
      if (p.cash < f.amount) return violation('debtNotCovered', { need: f.amount - p.cash });
      return null;
    case 'bankrupt':
      if (f.k !== 'debt') return violation('wrongPhase');
      if (f.debtor !== seat) return violation('notYourDecision');
      if (p.cash >= f.amount) return violation('canStillPay');
      if (liquidationValue(ctx, s, seat) >= f.amount) return violation('canStillRaise', { value: liquidationValue(ctx, s, seat) });
      return null;
    case 'endTurn':
      if (f.k !== 'turn') return violation('wrongPhase');
      if (s.active !== seat) return violation('notYourDecision');
      if (f.step !== 'post') return violation('mustRoll');
      return null;
    case 'resign':
      if (s.status !== 'playing') return violation('wrongPhase');
      if (f.k === 'turn' || (f.k === 'debt' && f.debtor === seat)) return null;
      return violation('wrongPhase');
    default:
      return violation('unknownAction');
  }
}

function spaceCheck(ctx: EngineContext, space: unknown): RuleViolation | null {
  if (!Number.isInteger(space) || (space as number) < 0 || (space as number) >= ctx.b.size) {
    return violation('badParameter', { space: String(space) });
  }
  return null;
}

function validatePropose(ctx: EngineContext, s: GameState, seat: Seat, a: Extract<Action, { t: 'propose' }>): RuleViolation | null {
  const w = tradeWindow(s);
  if (w === 'none') return violation('wrongPhase');
  if (!isSide(a.give) || !isSide(a.take)) return violation('badParameter', { offer: 'shape' });
  const shape = checkOfferShape(s, seat, a.to, a.give, a.take);
  if (shape) return shape;
  for (const i of [...a.give.spaces, ...a.take.spaces]) {
    if (!Number.isInteger(i) || i < 0 || i >= ctx.b.size || !s.props[i]) return violation('notProperty', { space: i });
  }
  const p = s.players[seat]!;
  if (p.proposals >= s.options.proposalCap) return violation('proposalLimit');
  if (s.offers.length >= s.options.maxOpenOffers) return violation('offerLimit');
  const counter = a.counterTo ?? null;
  if (counter !== null) {
    const orig = s.offers.find((o) => o.id === counter);
    if (!orig || orig.to !== seat || orig.from !== a.to) return violation('offerUnknown', { offer: String(counter) });
  } else if (s.offers.some((o) => o.from === seat && o.to === a.to)) {
    return violation('offerLimit');
  }
  if (w === 'debt') {
    const d = top(s) as Extract<Frame, { k: 'debt' }>;
    // While a debt is open, deals with the debtor may only bring cash in.
    if (seat === d.debtor) {
      if (a.give.cash > 0) return violation('offerDuringDebt');
    } else if (a.to === d.debtor) {
      if (a.take.cash > 0) return violation('offerDuringDebt');
    } else {
      return violation('offerDuringDebt');
    }
  }
  return checkSideAssets(ctx, s, seat, a.give) ?? checkSideAssets(ctx, s, a.to, a.take);
}

/** The enumerable part of a seat's current options. */
export interface LegalSet {
  seat: Seat;
  frame: FrameKind | null;
  /** True when the game cannot advance until this seat acts. */
  mustAct: boolean;
  simple: Action[];
  bid: { min: Money; max: Money } | null;
  build: SpaceIdx[];
  sell: SpaceIdx[];
  /** Built sets the seat may sell down in one exchange, with their street count. */
  sellGroups: { group: string; size: number }[];
  mortgage: SpaceIdx[];
  unmortgage: SpaceIdx[];
  canPropose: boolean;
  /** Incoming offers this seat may answer now. */
  respond: number[];
  /** Subset of `respond` that can be accepted now. */
  acceptable: number[];
  cancel: number[];
  declare: { min: number; max: number } | null;
  place: SpaceIdx[];
  fee: SpaceIdx[];
}

const SIMPLE: Action[] = [
  { t: 'rollOrder' },
  { t: 'roll' },
  { t: 'payJailFine' },
  { t: 'useJailCard' },
  { t: 'buy' },
  { t: 'decline' },
  { t: 'pass' },
  { t: 'payDebt' },
  { t: 'bankrupt' },
  { t: 'endTurn' },
];

export function legalSet(ctx: EngineContext, s: GameState, seat: Seat): LegalSet {
  const f = top(s);
  const out: LegalSet = {
    seat,
    frame: f ? f.k : null,
    mustAct: decisionSeats(s).includes(seat),
    simple: [],
    bid: null,
    build: [],
    sell: [],
    sellGroups: [],
    mortgage: [],
    unmortgage: [],
    canPropose: false,
    respond: [],
    acceptable: [],
    cancel: [],
    declare: null,
    place: [],
    fee: [],
  };
  const p = s.players[seat];
  if (!p || p.bankrupt || isOver(s)) return out;
  for (const a of SIMPLE) if (validate(ctx, s, seat, a) === null) out.simple.push(a);
  if (f?.k === 'auction' && f.bidders.includes(seat) && f.leader !== seat) {
    const min = nextBidMinimum(ctx, f);
    const max = ctx.r.auction.bidsLimitedToCash ? p.cash : Number.MAX_SAFE_INTEGER;
    if (max >= min) out.bid = { min, max };
  }
  const mode = managementMode(s, seat);
  if (mode !== 'none' && p.mgmt < s.options.managementCap) {
    for (const i of ctx.b.properties) {
      if (s.props[i]!.owner !== seat) continue;
      if (spaceDef(ctx.b, i).kind === 'street') {
        if (mode === 'full' && checkBuild(ctx, s, seat, i) === null) out.build.push(i);
        if (checkSell(ctx, s, seat, i) === null) out.sell.push(i);
      }
      if (checkMortgage(ctx, s, seat, i) === null) out.mortgage.push(i);
      if (mode === 'full' && checkUnmortgage(ctx, s, seat, i) === null) out.unmortgage.push(i);
    }
    for (const g of ctx.b.groupIds) {
      const list = ctx.b.groupStreets.get(g)!;
      if (list.every((i) => s.props[i]!.owner === seat) && groupHasBuildings(ctx, s, g)) out.sellGroups.push({ group: g, size: list.length });
    }
  }
  const w = tradeWindow(s);
  if (w !== 'none' && p.proposals < s.options.proposalCap && s.offers.length < s.options.maxOpenOffers) {
    if (w === 'open') out.canPropose = true;
    else {
      const d = f as Extract<Frame, { k: 'debt' }>;
      out.canPropose = true;
      if (seat !== d.debtor && s.players[d.debtor]!.bankrupt) out.canPropose = false;
    }
  }
  for (const o of s.offers) {
    if (o.to === seat && validate(ctx, s, seat, { t: 'respond', offer: o.id, accept: false }) === null) {
      out.respond.push(o.id);
      if (validate(ctx, s, seat, { t: 'respond', offer: o.id, accept: true }) === null) out.acceptable.push(o.id);
    }
    if (o.from === seat) out.cancel.push(o.id);
  }
  if (f?.k === 'shortage') {
    const i = f.eligible.indexOf(seat);
    if (i >= 0 && f.declared[i] === null) {
      const min = seat === f.requester ? 1 : 0;
      out.declare = { min, max: Math.max(min, affordableCapacity(ctx, s, seat, f.type)) };
    }
  }
  if (f?.k === 'place' && f.seat === seat) out.place = placeableSpaces(ctx, s, seat, f.type);
  if (f?.k === 'transferFee' && f.seat === seat) out.fee = f.spaces.slice();
  return out;
}

/**
 * Flatten a legal set into concrete commands. Bids are represented by a
 * small ladder of amounts; trades are omitted because their space is
 * combinatorial and agents build offers themselves.
 */
export function enumerateActions(ls: LegalSet, bidLadder: number[] = [0, 1, 10, 50]): Action[] {
  const out: Action[] = ls.simple.slice();
  if (ls.bid) {
    const seen = new Set<number>();
    for (const step of bidLadder) {
      const amt = Math.min(ls.bid.max, ls.bid.min + step);
      if (!seen.has(amt)) {
        seen.add(amt);
        out.push({ t: 'bid', amount: amt });
      }
    }
  }
  for (const i of ls.build) out.push({ t: 'build', space: i });
  for (const i of ls.sell) out.push({ t: 'sell', space: i });
  for (const g of ls.sellGroups) out.push({ t: 'sellGroup', group: g.group, levels: new Array<number>(g.size).fill(0) });
  for (const i of ls.mortgage) out.push({ t: 'mortgage', space: i });
  for (const i of ls.unmortgage) out.push({ t: 'unmortgage', space: i });
  for (const id of ls.respond) {
    if (ls.acceptable.includes(id)) out.push({ t: 'respond', offer: id, accept: true });
    out.push({ t: 'respond', offer: id, accept: false });
  }
  if (ls.declare) for (let c = ls.declare.min; c <= ls.declare.max; c++) out.push({ t: 'declare', count: c });
  for (const i of ls.place) out.push({ t: 'place', space: i });
  for (const i of ls.fee) {
    out.push({ t: 'feeChoice', space: i, unmortgage: false });
    out.push({ t: 'feeChoice', space: i, unmortgage: true });
  }
  return out;
}
