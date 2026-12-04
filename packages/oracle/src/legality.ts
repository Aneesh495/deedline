// Reference legality oracle.
//
// Written from the rule statements in docs/rules/FEATURE_MATRIX.md, in a
// different shape from the engine: every command is a list of named
// conditions evaluated over raw state. It reads state and board data only;
// it imports no engine logic. A differential test asks both implementations
// about thousands of commands in states reached by random play.

import type { Action, BoardConfig, GameState, RuleProfile, Seat, TradeSide } from '@deedline/engine';
import { type OracleBoard, isDeed, tables } from './tables.ts';

type Cond = [string, boolean];

const NO_LEADER = -1;

export class LegalityOracle {
  readonly t: OracleBoard;
  constructor(board: BoardConfig, rules: RuleProfile) {
    this.t = tables(board, rules);
  }

  /** Returns the first failing condition name, or null when the command is legal. */
  check(s: GameState, seat: Seat, a: Action): string | null {
    for (const [name, ok] of this.conditions(s, seat, a)) if (!ok) return name;
    return null;
  }

  legal(s: GameState, seat: Seat, a: Action): boolean {
    return this.check(s, seat, a) === null;
  }

  private conditions(s: GameState, seat: Seat, a: Action): Cond[] {
    const t = this.t;
    const r = t.rules;
    const me = s.players[seat];
    const live = s.status === 'order' || s.status === 'playing';
    const base: Cond[] = [
      ['game in progress', live],
      ['seat exists', !!me],
      ['seat solvent', !!me && !me.bankrupt],
    ];
    if (!base.every(([, ok]) => ok)) return base;
    const p = me!;
    const top = s.stack[s.stack.length - 1];
    const phase = top?.k ?? 'none';
    const isActive = s.active === seat;

    switch (a.t) {
      case 'rollOrder': {
        const ok = top?.k === 'orderRoll' && top.contenders.some((c, i) => c === seat && top.rolls[i] === null);
        return [...base, ['seat still to roll for order', ok]];
      }
      case 'roll':
        return [...base, ['turn phase', phase === 'turn'], ['active seat', isActive], ['roll pending', top?.k === 'turn' && top.step === 'pre']];
      case 'payJailFine':
      case 'useJailCard':
        return [
          ...base,
          ['turn phase', phase === 'turn'],
          ['active seat', isActive],
          ['in jail', p.inJail],
          ['start of turn', top?.k === 'turn' && top.step === 'pre' && !top.rolled],
          a.t === 'payJailFine' ? ['cash for fine', p.cash >= r.jail.fine] : ['holds a jail card', p.cards.length > 0],
        ];
      case 'buy':
        return [...base, ['buy phase', top?.k === 'buy' && top.seat === seat], ['cash for price', top?.k === 'buy' && p.cash >= t.price[top.space]!]];
      case 'decline':
        return [...base, ['buy phase', top?.k === 'buy' && top.seat === seat]];
      case 'bid': {
        if (top?.k !== 'auction') return [...base, ['auction phase', false]];
        const shortage = top.reason === 'shortage';
        const opening = shortage ? r.shortage.openingBid : r.auction.openingBid;
        const step = shortage ? r.shortage.increment : r.auction.increment;
        const floor = top.leader === NO_LEADER ? opening : top.high + step;
        return [
          ...base,
          ['eligible bidder', top.bidders.includes(seat)],
          ['not already leading', top.leader !== seat],
          ['whole amount', Number.isSafeInteger(a.amount)],
          ['meets minimum', a.amount >= floor],
          ['within cash', !r.auction.bidsLimitedToCash || a.amount <= p.cash],
        ];
      }
      case 'pass':
        if (top?.k !== 'auction') return [...base, ['auction phase', false]];
        return [...base, ['eligible bidder', top.bidders.includes(seat)], ['not leading', top.leader !== seat], ['not yet passed', !top.passed.includes(seat)]];
      case 'build':
        return [...base, ...this.window(s, seat, true), ...this.buildConds(s, seat, a.space, false)];
      case 'sell':
        return [...base, ...this.window(s, seat, false), ...this.sellConds(s, seat, a.space)];
      case 'sellGroup':
        return [...base, ...this.window(s, seat, false), ...this.groupSaleConds(s, seat, a.group, a.levels)];
      case 'mortgage': {
        const i = a.space;
        const ok = this.validSpace(i) && isDeed(t, i);
        return [
          ...base,
          ...this.window(s, seat, false),
          ['deed', ok],
          ['owned', ok && s.props[i]!.owner === seat],
          ['not mortgaged', ok && !s.props[i]!.mortgaged],
          ['set unbuilt', ok && (t.group[i] === null || this.groupLevels(s, t.group[i]!).every((l) => l === 0))],
        ];
      }
      case 'unmortgage': {
        const i = a.space;
        const ok = this.validSpace(i) && isDeed(t, i);
        return [
          ...base,
          ...this.window(s, seat, true),
          ['deed', ok],
          ['owned', ok && s.props[i]!.owner === seat],
          ['mortgaged', ok && s.props[i]!.mortgaged],
          ['cash for lift', ok && p.cash >= t.liftCost[i]!],
        ];
      }
      case 'propose':
        return [...base, ...this.proposeConds(s, seat, a)];
      case 'respond': {
        const o = s.offers.find((x) => x.id === a.offer);
        const tradeOpen = phase === 'turn' || phase === 'debt';
        const conds: Cond[] = [...base, ['offer exists', !!o], ['addressed to seat', !!o && o.to === seat], ['trade window', tradeOpen]];
        if (o && a.accept) {
          if (top?.k === 'debt') conds.push(['offer involves debtor', o.from === top.debtor || o.to === top.debtor]);
          conds.push(['proposer still holds side', this.holds(s, o.from, o.give)], ['recipient still holds side', this.holds(s, o.to, o.take)]);
        }
        return conds;
      }
      case 'cancelOffer': {
        const o = s.offers.find((x) => x.id === a.offer);
        return [...base, ['offer exists', !!o], ['own offer', !!o && o.from === seat]];
      }
      case 'declare': {
        if (top?.k !== 'shortage') return [...base, ['shortage phase', false]];
        const k = top.eligible.indexOf(seat);
        const lo = seat === top.requester ? 1 : 0;
        const hi = Math.max(lo, this.affordable(s, seat, top.type));
        return [
          ...base,
          ['eligible claimant', k >= 0],
          ['not yet declared', k >= 0 && top.declared[k] === null],
          ['whole count', Number.isInteger(a.count)],
          ['count in range', a.count >= lo && a.count <= hi],
        ];
      }
      case 'place': {
        if (top?.k !== 'place') return [...base, ['placement phase', false]];
        return [...base, ['winner places', top.seat === seat], ['placeable', this.placeable(s, seat, top.type).includes(a.space)]];
      }
      case 'feeChoice': {
        if (top?.k !== 'transferFee') return [...base, ['fee phase', false]];
        const conds: Cond[] = [...base, ['receiver decides', top.seat === seat], ['listed deed', top.spaces.includes(a.space)]];
        if (a.unmortgage) conds.push(['cash for lift', this.validSpace(a.space) && p.cash >= t.liftCost[a.space]!]);
        return conds;
      }
      case 'payDebt':
        return [...base, ['debt phase', top?.k === 'debt' && top.debtor === seat], ['cash covers debt', top?.k === 'debt' && p.cash >= top.amount]];
      case 'bankrupt': {
        if (top?.k !== 'debt') return [...base, ['debt phase', false]];
        return [
          ...base,
          ['debtor', top.debtor === seat],
          ['cannot pay from cash', p.cash < top.amount],
          ['cannot raise enough', this.raisable(s, seat) < top.amount],
        ];
      }
      case 'endTurn':
        return [...base, ['turn phase', phase === 'turn'], ['active seat', isActive], ['roll done', top?.k === 'turn' && top.step === 'post']];
      case 'resign':
        return [...base, ['playing', s.status === 'playing'], ['stable phase', phase === 'turn' || (top?.k === 'debt' && top.debtor === seat)]];
      default:
        return [...base, ['known command', false]];
    }
  }

  private validSpace(i: unknown): i is number {
    return Number.isInteger(i) && (i as number) >= 0 && (i as number) < this.t.n;
  }

  private window(s: GameState, seat: Seat, spending: boolean): Cond[] {
    const top = s.stack[s.stack.length - 1];
    let mode: 'full' | 'raise' | 'none' = 'none';
    if (s.status === 'playing' && top) {
      if (top.k === 'turn') mode = 'full';
      else if (top.k === 'debt' && top.debtor === seat) mode = 'raise';
      else if (top.k === 'buy' && top.seat === seat) mode = 'raise';
      else if (top.k === 'auction' && top.bidders.includes(seat)) mode = 'raise';
      else if (top.k === 'transferFee' && top.seat === seat) mode = 'raise';
    }
    return [
      ['management window', spending ? mode === 'full' : mode !== 'none'],
      ['management limit', s.players[seat]!.mgmt < s.options.managementCap],
    ];
  }

  private groupLevels(s: GameState, g: string): number[] {
    return (this.t.members[g] ?? []).map((i) => s.props[i]!.level);
  }

  private ownsWhole(s: GameState, seat: Seat, g: string): boolean {
    const m = this.t.members[g] ?? [];
    return m.length > 0 && m.every((i) => s.props[i]!.owner === seat);
  }

  private anyMortgaged(s: GameState, g: string): boolean {
    return (this.t.members[g] ?? []).some((i) => s.props[i]!.mortgaged);
  }

  private buildConds(s: GameState, seat: Seat, i: number, ignoreCash: boolean): Cond[] {
    const t = this.t;
    const street = this.validSpace(i) && t.kind[i] === 'street';
    if (!street) return [['street', false]];
    const g = t.group[i]!;
    const lv = this.groupLevels(s, g);
    const here = s.props[i]!.level;
    const hotelStep = here === 4;
    return [
      ['street', true],
      ['owned', s.props[i]!.owner === seat],
      ['whole set', this.ownsWhole(s, seat, g)],
      ['set unmortgaged', !this.anyMortgaged(s, g)],
      ['below hotel', here < 5],
      ['even build', here === Math.min(...lv)],
      [hotelStep ? 'hotel in bank' : 'house in bank', hotelStep ? s.bank.hotels >= 1 : s.bank.houses >= 1],
      ['cash for building', ignoreCash || s.players[seat]!.cash >= t.houseCost[i]!],
    ];
  }

  private sellConds(s: GameState, seat: Seat, i: number): Cond[] {
    const t = this.t;
    const street = this.validSpace(i) && t.kind[i] === 'street';
    if (!street) return [['street', false]];
    const here = s.props[i]!.level;
    return [
      ['street', true],
      ['owned', s.props[i]!.owner === seat],
      ['has a building', here > 0],
      ['even sale', here === Math.max(...this.groupLevels(s, t.group[i]!))],
      ['houses to exchange for hotel', here !== 5 || s.bank.houses >= 4],
    ];
  }

  private groupSaleConds(s: GameState, seat: Seat, g: string, levels: unknown): Cond[] {
    const m = this.t.members[g];
    if (!m) return [['group exists', false]];
    if (!Array.isArray(levels) || levels.length !== m.length) return [['levels sized to group', false]];
    const cur = m.map((i) => s.props[i]!.level);
    const tgt = levels as number[];
    const housesOf = (l: number) => (l === 5 ? 0 : l);
    let needHouses = 0;
    for (let k = 0; k < m.length; k++) needHouses += housesOf(tgt[k]!) - housesOf(cur[k]!);
    return [
      ['group exists', true],
      ['owned', m.every((i) => s.props[i]!.owner === seat)],
      ['targets are whole and not above current', tgt.every((x, k) => Number.isInteger(x) && x >= 0 && x <= cur[k]!)],
      ['something sold', tgt.some((x, k) => x < cur[k]!)],
      ['even result', Math.max(...tgt) - Math.min(...tgt) <= 1],
      ['bank has the houses', needHouses <= s.bank.houses],
    ];
  }

  private holds(s: GameState, seat: Seat, side: TradeSide): boolean {
    const p = s.players[seat];
    if (!p || p.bankrupt || side.cash > p.cash) return false;
    for (const i of side.spaces) {
      if (!this.validSpace(i) || !isDeed(this.t, i) || s.props[i]!.owner !== seat) return false;
      const g = this.t.group[i];
      if (g !== null && g !== undefined && this.groupLevels(s, g).some((l) => l > 0)) return false;
    }
    return side.cards.every((c) => p.cards.includes(c));
  }

  private proposeConds(s: GameState, seat: Seat, a: Extract<Action, { t: 'propose' }>): Cond[] {
    const top = s.stack[s.stack.length - 1];
    const window = s.status === 'playing' && (top?.k === 'turn' || top?.k === 'debt');
    const shapeOk = (x: unknown): x is TradeSide => {
      const v = x as TradeSide;
      return (
        !!v &&
        Number.isSafeInteger(v.cash) &&
        v.cash >= 0 &&
        Array.isArray(v.spaces) &&
        v.spaces.length <= 28 &&
        v.spaces.every((i) => Number.isInteger(i)) &&
        new Set(v.spaces).size === v.spaces.length &&
        Array.isArray(v.cards) &&
        v.cards.length <= 4 &&
        v.cards.every((c) => typeof c === 'string') &&
        new Set(v.cards).size === v.cards.length
      );
    };
    const target = s.players[a.to];
    const shaped = shapeOk(a.give) && shapeOk(a.take);
    const conds: Cond[] = [
      ['trade window', window],
      ['recipient exists', Number.isInteger(a.to) && !!target],
      ['not to self', a.to !== seat],
      ['recipient solvent', !!target && !target.bankrupt],
      ['well formed', shaped],
    ];
    if (!shaped || !target) return conds;
    const items = a.give.spaces.length + a.give.cards.length + a.take.spaces.length + a.take.cards.length;
    conds.push(['moves a deed or card', items > 0]);
    conds.push(['no deed on both sides', !a.give.spaces.some((i) => a.take.spaces.includes(i))]);
    conds.push(['spaces are deeds', [...a.give.spaces, ...a.take.spaces].every((i) => this.validSpace(i) && isDeed(this.t, i))]);
    conds.push(['proposal limit', s.players[seat]!.proposals < s.options.proposalCap]);
    conds.push(['open offer limit', s.offers.length < s.options.maxOpenOffers]);
    const counter = a.counterTo ?? null;
    if (counter !== null) {
      const o = s.offers.find((x) => x.id === counter);
      conds.push(['countered offer exists and was sent to seat by recipient', !!o && o.to === seat && o.from === a.to]);
    } else {
      conds.push(['no duplicate open offer', !s.offers.some((o) => o.from === seat && o.to === a.to)]);
    }
    if (top?.k === 'debt') {
      const d = top.debtor;
      const ok = seat === d ? a.give.cash === 0 : a.to === d ? a.take.cash === 0 : false;
      conds.push(['debt deals bring cash to the debtor only', ok]);
    }
    conds.push(['proposer holds side', this.holds(s, seat, a.give)], ['recipient holds side', this.holds(s, a.to, a.take)]);
    return conds;
  }

  /** Cash a seat could hold after selling all buildings and mortgaging every deed. */
  raisable(s: GameState, seat: Seat): number {
    let v = s.players[seat]!.cash;
    for (let i = 0; i < this.t.n; i++) {
      if (!isDeed(this.t, i)) continue;
      const pr = s.props[i]!;
      if (pr.owner !== seat) continue;
      v += pr.level * (this.t.houseCost[i]! / 2);
      if (!pr.mortgaged) v += this.t.mortgageValue[i]!;
    }
    return v;
  }

  placeable(s: GameState, seat: Seat, type: 'house' | 'hotel'): number[] {
    const out: number[] = [];
    for (const g of Object.keys(this.t.members)) {
      if (!this.ownsWhole(s, seat, g) || this.anyMortgaged(s, g)) continue;
      const lv = this.groupLevels(s, g);
      const lo = Math.min(...lv);
      for (const i of this.t.members[g]!) {
        const l = s.props[i]!.level;
        if (l !== lo) continue;
        if (type === 'house' && l < 4) out.push(i);
        if (type === 'hotel' && l === 4) out.push(i);
      }
    }
    return out.sort((x, y) => x - y);
  }

  affordable(s: GameState, seat: Seat, type: 'house' | 'hotel'): number {
    let units = 0;
    let cheapest = Infinity;
    for (const g of Object.keys(this.t.members)) {
      if (!this.ownsWhole(s, seat, g) || this.anyMortgaged(s, g)) continue;
      const lv = this.groupLevels(s, g);
      const add = type === 'house' ? lv.reduce((acc, l) => acc + (l < 4 ? 4 - l : 0), 0) : Math.min(...lv) >= 4 ? lv.filter((l) => l === 4).length : 0;
      if (add > 0) {
        units += add;
        cheapest = Math.min(cheapest, this.t.houseCost[this.t.members[g]![0]!]!);
      }
    }
    return units === 0 ? 0 : Math.min(units, Math.floor(s.players[seat]!.cash / cheapest));
  }
}
