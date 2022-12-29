// Whole-state invariants. These are checked after every command in tests
// and in the arena's audit mode. They are written as plain arithmetic over
// the state so that a bug in an incremental update cannot hide itself.

import { allCardIds, propertyDef } from './board.ts';
import { offerStillValid } from './trade.ts';
import type { EngineContext } from './state.ts';
import type { CardId, GameState } from './types.ts';
import { BANK, HOTEL_LEVEL } from './types.ts';

const DECISION_FRAMES = new Set(['orderRoll', 'turn', 'buy', 'auction', 'debt', 'shortage', 'place', 'transferFee']);

export function checkInvariants(ctx: EngineContext, s: GameState): string[] {
  const out: string[] = [];
  const { b, r } = ctx;
  const n = s.players.length;

  // Money: the bank is an unlimited source and sink, so the sum of player
  // cash equals the starting issue plus net bank outflow.
  let cash = 0;
  for (const p of s.players) {
    if (!Number.isSafeInteger(p.cash) || p.cash < 0) out.push(`seat ${p.seat} cash ${p.cash} is not a nonnegative integer`);
    cash += p.cash;
  }
  const expected = r.startingCash * n + s.bank.paidOut - s.bank.received;
  if (cash !== expected) out.push(`money not conserved: players hold ${cash}, ledger implies ${expected}`);

  // Building stock: finite, conserved between bank and board.
  let houses = 0;
  let hotels = 0;
  for (const i of b.properties) {
    const pr = s.props[i]!;
    const def = propertyDef(b, i);
    if (!Number.isInteger(pr.level) || pr.level < 0 || pr.level > HOTEL_LEVEL) out.push(`space ${i} level ${pr.level} out of range`);
    if (def.kind !== 'street' && pr.level !== 0) out.push(`non-street ${i} has buildings`);
    if (pr.level === HOTEL_LEVEL) hotels++;
    else houses += pr.level;
    if (pr.owner === BANK) {
      if (pr.mortgaged || pr.level) out.push(`bank-owned ${i} is mortgaged or built`);
    } else {
      const owner = s.players[pr.owner];
      if (!owner) out.push(`space ${i} owned by unknown seat ${pr.owner}`);
      else if (owner.bankrupt) out.push(`space ${i} owned by bankrupt seat ${pr.owner}`);
    }
    if (pr.mortgaged && pr.level) out.push(`mortgaged ${i} has buildings`);
  }
  if (houses + s.bank.houses !== r.stock.houses) out.push(`house stock: ${houses} on board + ${s.bank.houses} in bank != ${r.stock.houses}`);
  if (hotels + s.bank.hotels !== r.stock.hotels) out.push(`hotel stock: ${hotels} on board + ${s.bank.hotels} in bank != ${r.stock.hotels}`);
  if (s.bank.houses < 0 || s.bank.hotels < 0) out.push('negative bank stock');

  // Groups: buildings only on complete, fully unmortgaged sets, built evenly.
  for (const [g, list] of b.groupStreets) {
    const levels = list.map((i) => s.props[i]!.level);
    const built = levels.some((l) => l > 0);
    if (!built) continue;
    const owner = s.props[list[0]!]!.owner;
    if (list.some((i) => s.props[i]!.owner !== owner)) out.push(`group ${g} has buildings without single ownership`);
    if (list.some((i) => s.props[i]!.mortgaged)) out.push(`group ${g} has buildings and a mortgage`);
    if (Math.max(...levels) - Math.min(...levels) > 1) out.push(`group ${g} is unevenly built: ${levels.join(',')}`);
  }

  // Decks: every card is in exactly one place.
  for (const d of b.deckIds) {
    const all = allCardIds(b, d);
    const seen = new Map<CardId, number>();
    for (const c of s.decks[d].queue) seen.set(c, (seen.get(c) ?? 0) + 1);
    for (const p of s.players) for (const c of p.cards) if (b.cards.get(c)?.deck === d) seen.set(c, (seen.get(c) ?? 0) + 1);
    for (const c of all) if (seen.get(c) !== 1) out.push(`card ${c} appears ${seen.get(c) ?? 0} times`);
    for (const c of seen.keys()) if (!all.includes(c)) out.push(`foreign card ${c} in deck ${d}`);
    const q = s.decks[d];
    if (q.unseen < 0 || q.unseen > q.queue.length) out.push(`deck ${d} unseen ${q.unseen} out of range`);
  }
  for (const p of s.players) {
    for (const c of p.cards) {
      const meta = b.cards.get(c);
      if (!meta || meta.def.effect.type !== 'jailCard') out.push(`seat ${p.seat} holds non-keepable card ${c}`);
    }
  }

  // Players.
  for (const p of s.players) {
    if (p.pos < 0 || p.pos >= b.size) out.push(`seat ${p.seat} position ${p.pos} out of range`);
    if (p.inJail && p.pos !== b.jail) out.push(`seat ${p.seat} in jail but not on the jail space`);
    if (!p.inJail && p.jailAttempts !== 0) out.push(`seat ${p.seat} has jail attempts outside jail`);
    // After the last failed attempt the count reaches the maximum only while
    // the forced fine is outstanding and the move is still pending.
    const finePending = s.stack.some((f) => f.k === 'opJailMove' && f.seat === p.seat);
    const maxAttempts = finePending ? r.jail.maxAttempts : r.jail.maxAttempts - 1;
    if (p.jailAttempts < 0 || p.jailAttempts > maxAttempts) out.push(`seat ${p.seat} jail attempts ${p.jailAttempts} out of range`);
    if (p.bankrupt && (p.cash !== 0 || p.cards.length)) out.push(`bankrupt seat ${p.seat} still holds assets`);
  }
  const bankruptSeats = s.players.filter((p) => p.bankrupt).map((p) => p.seat);
  if (bankruptSeats.length !== s.eliminated.length || new Set(s.eliminated).size !== s.eliminated.length) {
    out.push('elimination list does not match bankrupt seats');
  }
  for (const e of s.eliminated) if (!s.players[e]?.bankrupt) out.push(`eliminated seat ${e} is not bankrupt`);

  // Control flow.
  const t = s.stack[s.stack.length - 1];
  if (s.status === 'order') {
    if (s.stack.length !== 1 || t?.k !== 'orderRoll') out.push('order phase must hold exactly the roll-order frame');
  } else if (s.status === 'playing') {
    if (!t || !DECISION_FRAMES.has(t.k)) out.push(`playing state is waiting on non-decision frame ${t?.k ?? 'none'}`);
    const turns = s.stack.filter((f) => f.k === 'turn').length;
    if (turns > 1) out.push('more than one turn frame');
    if (turns === 1 && s.stack[0]?.k !== 'turn') out.push('turn frame is not at the bottom of the stack');
    if (s.players[s.active]?.bankrupt && turns === 1) out.push('bankrupt seat holds the turn');
    if (s.order.length !== n || new Set(s.order).size !== n) out.push('turn order is not a permutation of seats');
  } else {
    if (s.stack.length) out.push(`${s.status} game has open frames`);
    if (s.status === 'finished') {
      const living = s.players.filter((p) => !p.bankrupt);
      if (living.length !== 1 || living[0]!.seat !== s.winner) out.push('finished game winner is not the last solvent seat');
    }
  }

  // Offers.
  if (s.offers.length > s.options.maxOpenOffers) out.push('too many open offers');
  for (const o of s.offers) {
    if (!offerStillValid(ctx, s, o)) out.push(`offer ${o.id} is open but no longer valid`);
  }
  return out;
}
