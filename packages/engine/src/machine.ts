// The rules state machine.
//
// apply() validates a command, executes it, then lets run() drain operation
// frames until the game waits on a decision again. Every state change happens
// inside apply(), so a game is fully determined by its seed and the ordered
// list of (seat, action) pairs. That is what the journal stores and what the
// verifier replays.
//
// Cancellation policy: when a seat goes bankrupt, pending operations that
// name it (landings, payments, jail moves, building claims) are dropped, its
// open offers are voided, and if it was the active seat its turn ends after
// any bank auctions of its former deeds.

import { nearestAhead, propertyDef, spaceDef, streetDef } from './board.ts';
import type { CardEffect } from './board.ts';
import { InvariantError, RuleError } from './errors.ts';
import {
  addLevel,
  affordableCapacity,
  applySellGroup,
  buildTypeAt,
  buildingsOwned,
  checkBuild,
  placeableSpaces,
  removeLevel,
  rentFor,
  transfer,
} from './economy.ts';
import { auctionPending, nextBidMinimum, validate } from './legal.ts';
import { rollDie } from './rng.ts';
import { transferFee } from './rules.ts';
import type { EngineContext } from './state.ts';
import { isOver, livingSeats, ownedBy, player, seatsAfter, top } from './state.ts';
import { offerFingerprint, offerStillValid, settleOffer } from './trade.ts';
import type {
  Action,
  AuctionItem,
  AuctionReason,
  BuildingType,
  DeckId,
  Frame,
  GameEvent,
  GameState,
  Money,
  Party,
  PayEntry,
  Seat,
  SpaceIdx,
} from './types.ts';
import { BANK, HOTEL_LEVEL } from './types.ts';

type F<K extends Frame['k']> = Extract<Frame, { k: K }>;

const SCHEDULER_GUARD = 100_000;

/** Validate and execute one command. Throws RuleError when illegal. */
export function apply(ctx: EngineContext, s: GameState, seat: Seat, a: Action): GameEvent[] {
  const v = validate(ctx, s, seat, a);
  if (v) throw new RuleError(v);
  const ev: GameEvent[] = [];
  execute(ctx, s, seat, a, ev);
  s.seq += 1;
  run(ctx, s, ev);
  voidStaleOffers(ctx, s, ev);
  return ev;
}

/** Like apply() but returns the violation instead of throwing. */
export function tryApply(
  ctx: EngineContext,
  s: GameState,
  seat: Seat,
  a: Action,
): { ok: true; events: GameEvent[] } | { ok: false; error: RuleError } {
  try {
    return { ok: true, events: apply(ctx, s, seat, a) };
  } catch (e) {
    if (e instanceof RuleError) return { ok: false, error: e };
    throw e;
  }
}

function rollDice(ctx: EngineContext, s: GameState): [number, number] {
  return [rollDie(s.rng, ctx.r.dice.sides), rollDie(s.rng, ctx.r.dice.sides)];
}

function turnFrame(s: GameState): F<'turn'> | undefined {
  for (const f of s.stack) if (f.k === 'turn') return f;
  return undefined;
}

function execute(ctx: EngineContext, s: GameState, seat: Seat, a: Action, ev: GameEvent[]): void {
  const f = top(s)!;
  const p = player(s, seat);
  switch (a.t) {
    case 'rollOrder':
      return rollForOrder(ctx, s, f as F<'orderRoll'>, seat, ev);
    case 'roll':
      return roll(ctx, s, f as F<'turn'>, ev);
    case 'payJailFine':
      transfer(s, seat, BANK, ctx.r.jail.fine, 'jailFine', ev);
      p.inJail = false;
      p.jailAttempts = 0;
      ev.push({ e: 'jailFree', seat, how: 'fine' });
      return;
    case 'useJailCard': {
      const card = p.cards.shift()!;
      const deck = ctx.b.cards.get(card)!.deck;
      s.decks[deck].queue.push(card);
      ev.push({ e: 'cardReturned', deck, card });
      p.inJail = false;
      p.jailAttempts = 0;
      ev.push({ e: 'jailFree', seat, how: 'card' });
      return;
    }
    case 'buy': {
      const bf = f as F<'buy'>;
      const price = propertyDef(ctx.b, bf.space).price;
      transfer(s, seat, BANK, price, 'purchase', ev);
      s.props[bf.space]!.owner = seat;
      ev.push({ e: 'buy', seat, space: bf.space, price });
      s.stack.pop();
      return;
    }
    case 'decline': {
      const bf = f as F<'buy'>;
      s.stack.pop();
      // § Don't want to buy it: any player may bid, including the one who declined.
      startAuction(s, { kind: 'deed', space: bf.space }, 'declined', livingSeats(s), ev);
      return;
    }
    case 'bid': {
      const af = f as F<'auction'>;
      af.high = a.amount;
      af.leader = seat;
      af.passed = [];
      af.bids += 1;
      ev.push({ e: 'bid', seat, amount: a.amount });
      return;
    }
    case 'pass': {
      const af = f as F<'auction'>;
      af.passed.push(seat);
      ev.push({ e: 'pass', seat, auto: false });
      return;
    }
    case 'build': {
      p.mgmt += 1;
      const type = buildTypeAt(s.props[a.space]!.level);
      if (shortageContested(ctx, s, seat, type)) {
        openShortage(ctx, s, seat, a.space, type, ev);
      } else {
        doBuild(ctx, s, seat, a.space, ev);
      }
      return;
    }
    case 'sell':
      p.mgmt += 1;
      removeLevel(ctx, s, a.space, ev);
      return;
    case 'sellGroup':
      p.mgmt += 1;
      applySellGroup(ctx, s, a.group, a.levels, ev);
      return;
    case 'mortgage': {
      p.mgmt += 1;
      const amount = propertyDef(ctx.b, a.space).mortgage;
      s.props[a.space]!.mortgaged = true;
      transfer(s, BANK, seat, amount, 'mortgage', ev);
      ev.push({ e: 'mortgage', seat, space: a.space, amount });
      return;
    }
    case 'unmortgage': {
      p.mgmt += 1;
      const amount = propertyDef(ctx.b, a.space).unmortgage;
      transfer(s, seat, BANK, amount, 'unmortgage', ev);
      s.props[a.space]!.mortgaged = false;
      ev.push({ e: 'unmortgage', seat, space: a.space, amount });
      return;
    }
    case 'propose':
      return propose(s, seat, a, ev);
    case 'respond':
      return respond(ctx, s, a.offer, a.accept, ev);
    case 'cancelOffer':
      closeOffer(s, a.offer, 'cancelled', ev);
      return;
    case 'declare': {
      const sf = f as F<'shortage'>;
      sf.declared[sf.eligible.indexOf(seat)] = a.count;
      if (a.count === 0 && seat !== sf.requester) s.waivers[sf.type].push(seat);
      return;
    }
    case 'place': {
      const pf = f as F<'place'>;
      s.stack.pop();
      const level = addLevel(s, a.space);
      ev.push({ e: 'place', seat, space: a.space, type: pf.type, price: pf.price });
      ev.push({ e: 'build', seat, space: a.space, level });
      return;
    }
    case 'feeChoice':
      return feeChoice(ctx, s, f as F<'transferFee'>, seat, a.space, a.unmortgage, ev);
    case 'payDebt': {
      const df = f as F<'debt'>;
      transfer(s, seat, df.creditor, df.amount, df.reason, ev);
      ev.push({ e: 'debtPaid', seat, creditor: df.creditor, amount: df.amount });
      s.stack.pop();
      return;
    }
    case 'bankrupt': {
      const df = f as F<'debt'>;
      declareBankruptcy(ctx, s, seat, df.creditor, ev);
      return;
    }
    case 'endTurn':
      s.stack.pop();
      if (s.stack.length !== 0) throw new InvariantError('turn ended with frames above the turn frame');
      return;
    case 'resign': {
      ev.push({ e: 'resign', seat });
      const df = f.k === 'debt' && f.debtor === seat ? f : null;
      declareBankruptcy(ctx, s, seat, df ? df.creditor : BANK, ev);
      return;
    }
  }
}

// ---------------------------------------------------------------- scheduler

/** Execute operation frames until a decision is needed or the game ends. */
export function run(ctx: EngineContext, s: GameState, ev: GameEvent[]): void {
  for (let guard = 0; guard < SCHEDULER_GUARD; guard++) {
    if (isOver(s)) return;
    if (s.status === 'playing' && livingSeats(s).length <= 1) {
      finish(s, ev);
      return;
    }
    const f = top(s);
    if (!f) {
      if (s.status !== 'playing') throw new InvariantError(`empty stack while ${s.status}`);
      startTurn(ctx, s, ev);
      continue;
    }
    switch (f.k) {
      case 'opLand':
        s.stack.pop();
        land(ctx, s, f, ev);
        continue;
      case 'opPay':
        s.stack.pop();
        stepPay(ctx, s, f, ev);
        continue;
      case 'opAuctionQueue':
        s.stack.pop();
        stepAuctionQueue(s, f, ev);
        continue;
      case 'opShortageSale':
        s.stack.pop();
        stepShortageSale(ctx, s, f, ev);
        continue;
      case 'opJailMove':
        s.stack.pop();
        jailMove(ctx, s, f, ev);
        continue;
      case 'opEndTurn':
        s.stack.pop();
        continue;
      case 'auction':
        if (settleAuction(ctx, s, f, ev)) continue;
        return;
      case 'shortage':
        if (settleShortage(ctx, s, f, ev)) continue;
        return;
      case 'transferFee':
        if (f.spaces.length === 0) {
          s.stack.pop();
          continue;
        }
        return;
      default:
        return;
    }
  }
  throw new InvariantError('scheduler did not settle');
}

function startTurn(ctx: EngineContext, s: GameState, ev: GameEvent[]): void {
  const next = s.active < 0 ? (s.order[0] as Seat) : nextLiving(s, s.active);
  s.turn += 1;
  if (s.options.turnCap !== null && s.turn > s.options.turnCap) {
    s.status = 'capped';
    s.stack = [];
    ev.push({ e: 'capped', turn: s.turn - 1 });
    return;
  }
  s.active = next;
  s.doubles = 0;
  for (const p of s.players) {
    p.mgmt = 0;
    p.proposals = 0;
  }
  s.waivers = { house: [], hotel: [] };
  for (const o of s.offers.slice()) {
    if (s.turn - o.turn >= s.options.offerTtlTurns) closeOffer(s, o.id, 'expired', ev);
  }
  s.stack.push({ k: 'turn', step: 'pre', rolled: false });
  ev.push({ e: 'turn', seat: next, turn: s.turn });
  void ctx;
}

function nextLiving(s: GameState, seat: Seat): Seat {
  const i = s.order.indexOf(seat);
  for (let k = 1; k <= s.order.length; k++) {
    const q = s.order[(i + k) % s.order.length] as Seat;
    if (!s.players[q]!.bankrupt) return q;
  }
  throw new InvariantError('no living seat');
}

function finish(s: GameState, ev: GameEvent[]): void {
  const living = livingSeats(s);
  if (living.length !== 1) throw new InvariantError(`finish with ${living.length} living seats`);
  s.status = 'finished';
  s.winner = living[0] as Seat;
  s.stack = [];
  for (const o of s.offers.slice()) closeOffer(s, o.id, 'void', ev);
  ev.push({ e: 'gameOver', winner: s.winner });
}

// ------------------------------------------------------------ order and roll

function rollForOrder(ctx: EngineContext, s: GameState, f: F<'orderRoll'>, seat: Seat, ev: GameEvent[]): void {
  const d = rollDice(ctx, s);
  f.rolls[f.contenders.indexOf(seat)] = d[0] + d[1];
  ev.push({ e: 'orderRoll', seat, d });
  if (f.rolls.some((r) => r === null)) return;
  const max = Math.max(...(f.rolls as number[]));
  const tied = f.contenders.filter((_, i) => f.rolls[i] === max);
  if (tied.length === 1) {
    // § Who goes first: the highest roller starts and play moves to the left,
    // which is increasing seat index around the table.
    const first = tied[0] as Seat;
    const n = s.players.length;
    s.order = Array.from({ length: n }, (_, k) => (first + k) % n);
    s.status = 'playing';
    s.stack.pop();
    ev.push({ e: 'orderDecided', order: s.order.slice() });
    return;
  }
  // Ties for the highest roll are broken by a re-roll among the tied seats.
  f.round += 1;
  f.contenders = tied;
  f.rolls = tied.map(() => null);
  ev.push({ e: 'orderTie', seats: tied.slice() });
}

function roll(ctx: EngineContext, s: GameState, tf: F<'turn'>, ev: GameEvent[]): void {
  const seat = s.active;
  const p = player(s, seat);
  const d = rollDice(ctx, s);
  const total = d[0] + d[1];
  const doubles = d[0] === d[1];
  s.lastDice = d;
  tf.rolled = true;
  if (p.inJail) {
    ev.push({ e: 'dice', seat, d, purpose: 'jail' });
    tf.step = 'post';
    if (doubles) {
      // § Jail option 3: doubles free you; move by that roll and the turn ends.
      p.inJail = false;
      p.jailAttempts = 0;
      ev.push({ e: 'jailFree', seat, how: 'doubles' });
      moveForward(ctx, s, seat, total, 'roll', ev);
      s.stack.push({ k: 'opLand', seat, space: p.pos, mod: 'none', dice: total });
      return;
    }
    p.jailAttempts += 1;
    if (p.jailAttempts >= ctx.r.jail.maxAttempts) {
      // Third failed attempt: pay the fine, then move by this roll.
      s.stack.push({ k: 'opJailMove', seat, total });
      charge(s, seat, BANK, ctx.r.jail.fine, 'jailFine', ev);
    } else {
      ev.push({ e: 'jailStay', seat, attempts: p.jailAttempts });
    }
    return;
  }
  ev.push({ e: 'dice', seat, d, purpose: 'move' });
  if (doubles) s.doubles += 1;
  if (doubles && s.doubles >= ctx.r.doublesLimit) {
    // § Doubles three times in a row: straight to jail, the move is not made.
    sendToJail(ctx, s, seat, 'doubles', ev);
    return;
  }
  tf.step = doubles ? 'pre' : 'post';
  moveForward(ctx, s, seat, total, 'roll', ev);
  s.stack.push({ k: 'opLand', seat, space: p.pos, mod: 'none', dice: total });
}

function jailMove(ctx: EngineContext, s: GameState, f: F<'opJailMove'>, ev: GameEvent[]): void {
  const p = player(s, f.seat);
  if (p.bankrupt) return;
  p.inJail = false;
  p.jailAttempts = 0;
  ev.push({ e: 'jailFree', seat: f.seat, how: 'forcedFine' });
  moveForward(ctx, s, f.seat, f.total, 'roll', ev);
  s.stack.push({ k: 'opLand', seat: f.seat, space: p.pos, mod: 'none', dice: f.total });
}

/** Forward movement; passing or landing on the start space pays the salary. */
function moveForward(ctx: EngineContext, s: GameState, seat: Seat, steps: number, via: 'roll' | 'card', ev: GameEvent[]): void {
  const p = player(s, seat);
  const from = p.pos;
  const to = (from + steps) % ctx.b.size;
  p.pos = to;
  ev.push({ e: 'move', seat, from, to, via });
  if (steps > 0 && from + steps >= ctx.b.size) {
    transfer(s, BANK, seat, ctx.r.salary, 'salary', ev);
    ev.push({ e: 'salary', seat, amount: ctx.r.salary });
  }
}

function sendToJail(ctx: EngineContext, s: GameState, seat: Seat, reason: 'space' | 'card' | 'doubles', ev: GameEvent[]): void {
  const p = player(s, seat);
  const from = p.pos;
  p.pos = ctx.b.jail;
  p.inJail = true;
  p.jailAttempts = 0;
  ev.push({ e: 'jail', seat, reason });
  ev.push({ e: 'move', seat, from, to: ctx.b.jail, via: 'jail' });
  if (seat === s.active) {
    s.doubles = 0;
    const tf = turnFrame(s);
    if (tf) tf.step = 'post';
  }
}

// ------------------------------------------------------------------ landing

function land(ctx: EngineContext, s: GameState, f: F<'opLand'>, ev: GameEvent[]): void {
  const p = player(s, f.seat);
  if (p.bankrupt) return;
  const def = spaceDef(ctx.b, f.space);
  switch (def.kind) {
    case 'start':
    case 'jail':
    case 'rest':
      return;
    case 'goToJail':
      sendToJail(ctx, s, f.seat, 'space', ev);
      return;
    case 'tax':
      charge(s, f.seat, BANK, def.amount, 'tax', ev);
      return;
    case 'deck':
      drawCard(ctx, s, f.seat, def.deck, ev);
      return;
    default: {
      const pr = s.props[f.space]!;
      if (pr.owner === BANK) {
        s.stack.push({ k: 'buy', seat: f.seat, space: f.space });
        return;
      }
      if (pr.owner === f.seat || pr.mortgaged) return;
      let dice = f.dice;
      if (def.kind === 'utility' && (f.mod === 'utilityTen' || dice === 0)) {
        // Utility rent needs a dice total. After card movement there is no
        // movement roll, so the lander rolls now.
        const d = rollDice(ctx, s);
        ev.push({ e: 'dice', seat: f.seat, d, purpose: 'utility' });
        dice = d[0] + d[1];
      }
      charge(s, f.seat, pr.owner, rentFor(ctx, s, f.space, dice, f.mod), 'rent', ev);
    }
  }
}

/** Pay if possible, otherwise open a debt the seat must resolve. */
function charge(s: GameState, from: Seat, to: Party, amount: Money, reason: string, ev: GameEvent[]): void {
  if (amount <= 0) return;
  const p = player(s, from);
  if (p.cash >= amount) {
    transfer(s, from, to, amount, reason, ev);
    return;
  }
  s.stack.push({ k: 'debt', debtor: from, creditor: to, amount, reason });
  ev.push({ e: 'debt', seat: from, creditor: to, amount, reason });
}

function stepPay(_ctx: EngineContext, s: GameState, f: F<'opPay'>, ev: GameEvent[]): void {
  const [first, ...rest] = f.queue;
  if (!first) return;
  if (rest.length) s.stack.push({ k: 'opPay', queue: rest });
  const fromDead = first.from !== BANK && player(s, first.from).bankrupt;
  const toDead = first.to !== BANK && player(s, first.to).bankrupt;
  if (fromDead || toDead) return;
  if (first.from === BANK) transfer(s, BANK, first.to, first.amount, first.reason, ev);
  else charge(s, first.from, first.to, first.amount, first.reason, ev);
}

// -------------------------------------------------------------------- cards

function drawCard(ctx: EngineContext, s: GameState, seat: Seat, deck: DeckId, ev: GameEvent[]): void {
  const d = s.decks[deck];
  const card = d.queue.shift();
  if (card === undefined) throw new InvariantError(`deck ${deck} is empty`);
  if (d.unseen > 0) d.unseen -= 1;
  ev.push({ e: 'card', seat, deck, card });
  const def = ctx.b.cards.get(card)!.def;
  // § Chance and Community Chest: the card goes back to the bottom when its
  // instruction is done. A jail card stays with the player instead. The card
  // is returned before follow-up movement resolves, so a chained draw from the
  // same deck can never find it missing.
  if (def.effect.type === 'jailCard') player(s, seat).cards.push(card);
  else d.queue.push(card);
  applyEffect(ctx, s, seat, def.effect, ev);
}

function applyEffect(ctx: EngineContext, s: GameState, seat: Seat, e: CardEffect, ev: GameEvent[]): void {
  const p = player(s, seat);
  switch (e.type) {
    case 'advanceTo': {
      const target = ctx.b.keyToIndex.get(e.target)!;
      const steps = (target - p.pos + ctx.b.size) % ctx.b.size;
      moveForward(ctx, s, seat, steps, 'card', ev);
      s.stack.push({ k: 'opLand', seat, space: target, mod: 'none', dice: 0 });
      return;
    }
    case 'advanceToNearest': {
      const target = nearestAhead(ctx.b, p.pos, e.kind);
      const steps = (target - p.pos + ctx.b.size) % ctx.b.size;
      moveForward(ctx, s, seat, steps, 'card', ev);
      s.stack.push({ k: 'opLand', seat, space: target, mod: e.kind === 'transit' ? 'transitDouble' : 'utilityTen', dice: 0 });
      return;
    }
    case 'moveBack': {
      const from = p.pos;
      p.pos = (from - e.steps + ctx.b.size) % ctx.b.size;
      ev.push({ e: 'move', seat, from, to: p.pos, via: 'card' });
      s.stack.push({ k: 'opLand', seat, space: p.pos, mod: 'none', dice: 0 });
      return;
    }
    case 'goToJail':
      sendToJail(ctx, s, seat, 'card', ev);
      return;
    case 'receive':
      transfer(s, BANK, seat, e.amount, 'card', ev);
      return;
    case 'pay':
      charge(s, seat, BANK, e.amount, 'card', ev);
      return;
    case 'payEachPlayer': {
      const queue: PayEntry[] = seatsAfter(s, seat).map((q) => ({ from: seat, to: q, amount: e.amount, reason: 'card' }));
      if (queue.length) s.stack.push({ k: 'opPay', queue });
      return;
    }
    case 'collectFromEachPlayer': {
      const queue: PayEntry[] = seatsAfter(s, seat).map((q) => ({ from: q, to: seat, amount: e.amount, reason: 'card' }));
      if (queue.length) s.stack.push({ k: 'opPay', queue });
      return;
    }
    case 'repairs': {
      const { houses, hotels } = buildingsOwned(ctx, s, seat);
      charge(s, seat, BANK, houses * e.perHouse + hotels * e.perHotel, 'repairs', ev);
      return;
    }
    case 'jailCard':
      return;
  }
}

// ----------------------------------------------------------------- auctions

function startAuction(s: GameState, item: AuctionItem, reason: AuctionReason, bidders: Seat[], ev: GameEvent[]): void {
  s.stack.push({ k: 'auction', item, reason, bidders: bidders.slice(), high: 0, leader: BANK, passed: [], bids: 0 });
  ev.push({ e: 'auctionStart', item, reason, bidders: bidders.slice() });
}

/**
 * Auto-pass bidders who could not reach the next bid even after selling and
 * mortgaging everything, then close the auction once nobody is left to
 * respond (§ the Banker ends the auction when no player will raise).
 */
function settleAuction(ctx: EngineContext, s: GameState, f: F<'auction'>, ev: GameEvent[]): boolean {
  const min = nextBidMinimum(ctx, f);
  for (const b of auctionPending(f)) {
    if (liquidation(ctx, s, b) < min) {
      f.passed.push(b);
      ev.push({ e: 'pass', seat: b, auto: true });
    }
  }
  if (auctionPending(f).length > 0) return false;
  s.stack.pop();
  closeAuction(ctx, s, f, ev);
  return true;
}

function liquidation(ctx: EngineContext, s: GameState, seat: Seat): Money {
  const p = player(s, seat);
  if (p.bankrupt) return -1;
  if (ctx.r.auction.bidsLimitedToCash) {
    let v = p.cash;
    for (const i of ctx.b.properties) {
      const pr = s.props[i]!;
      if (pr.owner !== seat) continue;
      const def = propertyDef(ctx.b, i);
      if (def.kind === 'street') v += (pr.level * def.houseCost) / 2;
      if (!pr.mortgaged) v += def.mortgage;
    }
    return v;
  }
  return Number.MAX_SAFE_INTEGER;
}

function closeAuction(ctx: EngineContext, s: GameState, f: F<'auction'>, ev: GameEvent[]): void {
  if (f.leader === BANK) {
    ev.push({ e: 'auctionEnd', item: f.item, winner: BANK, amount: 0 });
    if (f.item.kind === 'building') {
      const sale = nearestShortageSale(s);
      if (sale) sale.remaining = 0;
    }
    return;
  }
  const w = f.leader;
  transfer(s, w, BANK, f.high, f.item.kind === 'deed' ? 'auction' : 'shortageAuction', ev);
  ev.push({ e: 'auctionEnd', item: f.item, winner: w, amount: f.high });
  if (f.item.kind === 'deed') {
    s.props[f.item.space]!.owner = w;
    return;
  }
  const sale = nearestShortageSale(s);
  if (sale) sale.demand[w] = Math.max(0, (sale.demand[w] ?? 0) - 1);
  s.stack.push({ k: 'place', seat: w, type: f.item.type, price: f.high });
  void ctx;
}

function stepAuctionQueue(s: GameState, f: F<'opAuctionQueue'>, ev: GameEvent[]): void {
  const [first, ...rest] = f.spaces;
  if (first === undefined) return;
  if (rest.length) s.stack.push({ k: 'opAuctionQueue', spaces: rest });
  if (s.props[first]!.owner !== BANK) return;
  startAuction(s, { kind: 'deed', space: first }, 'bankruptcy', livingSeats(s), ev);
}

// --------------------------------------------------------- building shortage

function doBuild(ctx: EngineContext, s: GameState, seat: Seat, space: SpaceIdx, ev: GameEvent[]): void {
  transfer(s, seat, BANK, streetDef(ctx.b, space).houseCost, 'build', ev);
  const level = addLevel(s, space);
  ev.push({ e: 'build', seat, space, level });
}

function stockOf(s: GameState, type: BuildingType): number {
  return type === 'house' ? s.bank.houses : s.bank.hotels;
}

/**
 * § Not enough buildings: an auction is needed only when two or more players
 * want more of a building type than the bank holds. Demand is measured as
 * what each player could place and pay for at list price; players who
 * declined a claim this turn are not asked again until the next turn.
 */
function shortageContested(ctx: EngineContext, s: GameState, seat: Seat, type: BuildingType): boolean {
  if (!ctx.r.shortage.auction) return false;
  const stock = stockOf(s, type);
  let others = 0;
  let total = affordableCapacity(ctx, s, seat, type);
  for (const q of livingSeats(s)) {
    if (q === seat || s.waivers[type].includes(q)) continue;
    if (player(s, q).cash < ctx.r.shortage.openingBid) continue;
    const c = affordableCapacity(ctx, s, q, type);
    if (c > 0) {
      others += 1;
      total += c;
    }
  }
  return others > 0 && stock < total;
}

function openShortage(ctx: EngineContext, s: GameState, seat: Seat, space: SpaceIdx, type: BuildingType, ev: GameEvent[]): void {
  const eligible: Seat[] = [seat];
  for (const q of seatsAfter(s, seat)) {
    if (s.waivers[type].includes(q)) continue;
    if (player(s, q).cash < ctx.r.shortage.openingBid) continue;
    if (affordableCapacity(ctx, s, q, type) > 0) eligible.push(q);
  }
  s.stack.push({ k: 'shortage', type, requester: seat, space, eligible, declared: eligible.map(() => null) });
  ev.push({ e: 'shortage', type, requester: seat, available: stockOf(s, type) });
}

function settleShortage(ctx: EngineContext, s: GameState, f: F<'shortage'>, ev: GameEvent[]): boolean {
  if (f.declared.some((d) => d === null)) return false;
  s.stack.pop();
  const demand = (f.declared as number[]).reduce((a, b) => a + b, 0);
  const stock = stockOf(s, f.type);
  if (demand <= stock) {
    ev.push({ e: 'shortageResult', type: f.type, demand, contested: false });
    // Everyone asked has stated a demand that fits; nobody is asked again
    // for this building type until the next turn.
    for (const q of f.eligible) if (!s.waivers[f.type].includes(q)) s.waivers[f.type].push(q);
    if (checkBuild(ctx, s, f.requester, f.space) === null) doBuild(ctx, s, f.requester, f.space, ev);
    return true;
  }
  ev.push({ e: 'shortageResult', type: f.type, demand, contested: true });
  const perSeat = s.players.map(() => 0);
  f.eligible.forEach((q, i) => {
    perSeat[q] = f.declared[i] as number;
  });
  s.stack.push({ k: 'opShortageSale', type: f.type, demand: perSeat, remaining: stock });
  return true;
}

function stepShortageSale(ctx: EngineContext, s: GameState, f: F<'opShortageSale'>, ev: GameEvent[]): void {
  if (f.remaining <= 0 || stockOf(s, f.type) < 1) return;
  const bidders = livingSeats(s).filter(
    (q) =>
      (f.demand[q] ?? 0) > 0 &&
      player(s, q).cash >= ctx.r.shortage.openingBid &&
      placeableSpaces(ctx, s, q, f.type).length > 0,
  );
  // With fewer than two interested players there is no contest left; the
  // remaining player can build at list price through the normal command.
  if (bidders.length < 2) return;
  s.stack.push({ ...f, demand: f.demand.slice(), remaining: f.remaining - 1 });
  startAuction(s, { kind: 'building', type: f.type }, 'shortage', bidders, ev);
}

function nearestShortageSale(s: GameState): F<'opShortageSale'> | undefined {
  for (let i = s.stack.length - 1; i >= 0; i--) {
    const f = s.stack[i]!;
    if (f.k === 'opShortageSale') return f;
  }
  return undefined;
}

// ------------------------------------------------------------------- trades

function propose(s: GameState, seat: Seat, a: Extract<Action, { t: 'propose' }>, ev: GameEvent[]): void {
  player(s, seat).proposals += 1;
  const counterTo = a.counterTo ?? null;
  if (counterTo !== null) closeOffer(s, counterTo, 'declined', ev);
  const give = { cash: a.give.cash, spaces: a.give.spaces.slice(), cards: a.give.cards.slice() };
  const take = { cash: a.take.cash, spaces: a.take.spaces.slice(), cards: a.take.cards.slice() };
  const id = s.nextOfferId++;
  s.offers.push({ id, from: seat, to: a.to, give, take, turn: s.turn, seq: s.seq, fingerprint: offerFingerprint(s, { from: seat, to: a.to, give, take }), counterTo });
  ev.push({ e: 'offer', id, from: seat, to: a.to });
}

function closeOffer(s: GameState, id: number, result: 'accepted' | 'declined' | 'cancelled' | 'expired' | 'stale' | 'void', ev: GameEvent[]): void {
  const i = s.offers.findIndex((o) => o.id === id);
  if (i < 0) return;
  const [o] = s.offers.splice(i, 1);
  ev.push({ e: 'offerClosed', id, from: o!.from, to: o!.to, result });
}

function respond(ctx: EngineContext, s: GameState, id: number, accept: boolean, ev: GameEvent[]): void {
  const o = s.offers.find((x) => x.id === id)!;
  if (!accept) {
    closeOffer(s, id, 'declined', ev);
    return;
  }
  closeOffer(s, id, 'accepted', ev);
  const received = settleOffer(ctx, s, o, ev);
  if (ctx.r.mortgage.transferFeeRate > 0) {
    for (const [seat, spaces] of received) s.stack.push({ k: 'transferFee', seat, spaces });
  }
}

/** Void offers that can no longer settle exactly as proposed. */
function voidStaleOffers(ctx: EngineContext, s: GameState, ev: GameEvent[]): void {
  for (const o of s.offers.slice()) {
    if (!offerStillValid(ctx, s, o)) closeOffer(s, o.id, 'stale', ev);
  }
}

function feeChoice(ctx: EngineContext, s: GameState, f: F<'transferFee'>, seat: Seat, space: SpaceIdx, unmortgage: boolean, ev: GameEvent[]): void {
  f.spaces.splice(f.spaces.indexOf(space), 1);
  const def = propertyDef(ctx.b, space);
  if (unmortgage) {
    transfer(s, seat, BANK, def.unmortgage, 'unmortgage', ev);
    s.props[space]!.mortgaged = false;
    ev.push({ e: 'unmortgage', seat, space, amount: def.unmortgage });
    ev.push({ e: 'fee', seat, space, amount: 0, unmortgaged: true });
    return;
  }
  const fee = transferFee(ctx.r, def.mortgage);
  ev.push({ e: 'fee', seat, space, amount: fee, unmortgaged: false });
  charge(s, seat, BANK, fee, 'transferFee', ev);
}

// --------------------------------------------------------------- bankruptcy

/**
 * § Help! I can't pay. Buildings are sold to the bank at half cost first.
 * Owing a player: every deed goes to the creditor mortgaged, with all cash
 * and jail cards. Owing the bank: deeds return unmortgaged and are auctioned
 * in board order, cash goes to the bank, jail cards go to the bottom of
 * their decks.
 */
function declareBankruptcy(ctx: EngineContext, s: GameState, seat: Seat, creditor: Party, ev: GameEvent[]): void {
  const p = player(s, seat);
  s.stack = s.stack.filter((fr) => !(fr.k === 'debt' && fr.debtor === seat));
  const toPlayer = creditor !== BANK && !player(s, creditor).bankrupt;
  const effectiveCreditor: Party = toPlayer ? creditor : BANK;
  ev.push({ e: 'bankrupt', seat, creditor: effectiveCreditor });

  for (const i of ctx.b.streets) {
    const pr = s.props[i]!;
    if (pr.owner !== seat || pr.level === 0) continue;
    const refund = (pr.level * streetDef(ctx.b, i).houseCost) / 2;
    if (pr.level === HOTEL_LEVEL) s.bank.hotels += 1;
    else s.bank.houses += pr.level;
    pr.level = 0;
    ev.push({ e: 'sell', seat, space: i, level: 0 });
    transfer(s, BANK, seat, refund, 'liquidation', ev);
  }

  const owned = ownedBy(s, ctx, seat);
  let auctions: SpaceIdx[] = [];
  if (toPlayer) {
    for (const i of owned) {
      const pr = s.props[i]!;
      if (pr.mortgaged) continue;
      pr.mortgaged = true;
      const amount = propertyDef(ctx.b, i).mortgage;
      transfer(s, BANK, seat, amount, 'liquidation', ev);
      ev.push({ e: 'mortgage', seat, space: i, amount });
    }
    if (p.cash > 0) transfer(s, seat, creditor, p.cash, 'bankruptcy', ev);
    for (const i of owned) s.props[i]!.owner = creditor;
    player(s, creditor).cards.push(...p.cards);
    p.cards = [];
    if (ctx.r.mortgage.transferFeeRate > 0 && owned.length) s.stack.push({ k: 'transferFee', seat: creditor, spaces: owned.slice() });
  } else {
    if (p.cash > 0) transfer(s, seat, BANK, p.cash, 'bankruptcy', ev);
    for (const i of owned) {
      const pr = s.props[i]!;
      pr.owner = BANK;
      pr.mortgaged = false;
      pr.level = 0;
    }
    for (const c of p.cards) {
      const deck = ctx.b.cards.get(c)!.deck;
      s.decks[deck].queue.push(c);
      ev.push({ e: 'cardReturned', deck, card: c });
    }
    p.cards = [];
    auctions = owned;
  }
  p.bankrupt = true;
  // A seat that leaves while jailed (for example unable to pay the forced
  // fine) no longer occupies the jail.
  p.inJail = false;
  p.jailAttempts = 0;
  s.eliminated.push(seat);
  for (const o of s.offers.slice()) if (o.from === seat || o.to === seat) closeOffer(s, o.id, 'void', ev);

  s.stack = s.stack.flatMap((fr) => cancelFor(fr, seat));
  if (seat === s.active) s.stack = s.stack.filter((fr) => fr.k !== 'turn');
  if (auctions.length) s.stack.push({ k: 'opAuctionQueue', spaces: auctions });
}

function cancelFor(fr: Frame, seat: Seat): Frame[] {
  switch (fr.k) {
    case 'opLand':
    case 'opJailMove':
    case 'buy':
    case 'place':
    case 'transferFee':
      return fr.seat === seat ? [] : [fr];
    case 'opPay': {
      const queue = fr.queue.filter((e) => e.from !== seat && e.to !== seat);
      return queue.length ? [{ ...fr, queue }] : [];
    }
    case 'auction':
      return [{ ...fr, bidders: fr.bidders.filter((b) => b !== seat), passed: fr.passed.filter((b) => b !== seat) }];
    case 'shortage': {
      if (fr.requester === seat) return [];
      const keep = fr.eligible.map((q, i) => [q, fr.declared[i]] as const).filter(([q]) => q !== seat);
      return [{ ...fr, eligible: keep.map(([q]) => q), declared: keep.map(([, d]) => d ?? null) }];
    }
    case 'opShortageSale': {
      const demand = fr.demand.slice();
      demand[seat] = 0;
      return [{ ...fr, demand }];
    }
    default:
      return [fr];
  }
}
