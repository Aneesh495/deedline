// Trades between players (§ Deals & Trades).
//
// An offer moves cash, deeds and jail cards in both directions. It must move
// at least one deed or card: a cash-only transfer would be a loan or a gift,
// which the instructions rule out. Streets can only change hands when no
// building stands anywhere in their color set. An offer records a
// fingerprint of every asset it names; if any of them changes before the
// response, the engine voids the offer instead of letting a stale view settle.

import { propertyDef, spaceDef } from './board.ts';
import type { RuleViolation } from './errors.ts';
import { violation } from './errors.ts';
import { groupHasBuildings, transfer } from './economy.ts';
import { hashValue } from './hash.ts';
import { transferFee } from './rules.ts';
import type { EngineContext } from './state.ts';
import { player } from './state.ts';
import type { CardId, GameEvent, GameState, Seat, SpaceIdx, TradeOffer, TradeSide } from './types.ts';

export const MAX_TRADE_ITEMS = 28;

function sideItems(t: TradeSide): number {
  return t.spaces.length + t.cards.length;
}

function wellFormedSide(t: unknown): t is TradeSide {
  if (!t || typeof t !== 'object') return false;
  const x = t as TradeSide;
  return (
    Number.isSafeInteger(x.cash) &&
    x.cash >= 0 &&
    Array.isArray(x.spaces) &&
    x.spaces.length <= MAX_TRADE_ITEMS &&
    x.spaces.every((i) => Number.isInteger(i)) &&
    new Set(x.spaces).size === x.spaces.length &&
    Array.isArray(x.cards) &&
    x.cards.length <= 4 &&
    x.cards.every((c) => typeof c === 'string') &&
    new Set(x.cards).size === x.cards.length
  );
}

/** Check that `seat` currently holds everything in `side` and may trade it. */
export function checkSideAssets(ctx: EngineContext, s: GameState, seat: Seat, side: TradeSide): RuleViolation | null {
  const p = player(s, seat);
  if (side.cash > p.cash) return violation('insufficientCash', { need: side.cash - p.cash, seat });
  for (const i of side.spaces) {
    const pr = s.props[i];
    if (!pr) return violation('notProperty', { space: i });
    if (pr.owner !== seat) return violation('offerAssetNotHeld', { space: i, seat });
    const def = spaceDef(ctx.b, i);
    if (def.kind === 'street' && groupHasBuildings(ctx, s, def.group)) return violation('buildingsInSet', { space: i });
  }
  for (const c of side.cards) {
    if (!p.cards.includes(c)) return violation('offerAssetNotHeld', { card: c, seat });
  }
  return null;
}

/** Structural checks that do not depend on who holds what. */
export function checkOfferShape(s: GameState, from: Seat, to: Seat, give: unknown, take: unknown): RuleViolation | null {
  if (!Number.isInteger(to) || !s.players[to]) return violation('badParameter', { to: String(to) });
  if (to === from) return violation('offerSelf');
  if (s.players[to]!.bankrupt) return violation('bankruptSeat', { seat: to });
  if (!wellFormedSide(give) || !wellFormedSide(take)) return violation('badParameter', { offer: 'shape' });
  if (sideItems(give) + sideItems(take) === 0) return violation('offerEmpty');
  const overlap = give.spaces.some((i) => take.spaces.includes(i));
  if (overlap) return violation('badParameter', { offer: 'overlap' });
  return null;
}

export function offerFingerprint(s: GameState, o: { from: Seat; to: Seat; give: TradeSide; take: TradeSide }): string {
  const assets = [...o.give.spaces, ...o.take.spaces].sort((a, b) => a - b).map((i) => {
    const pr = s.props[i]!;
    return [i, pr.owner, pr.mortgaged ? 1 : 0, pr.level];
  });
  const cards = [...o.give.cards, ...o.take.cards].sort().map((c) => [c, holderOf(s, c)]);
  return hashValue({ assets, cards });
}

function holderOf(s: GameState, card: CardId): number {
  for (const p of s.players) if (p.cards.includes(card)) return p.seat;
  return -1;
}

/** True when the offer can still settle exactly as proposed. */
export function offerStillValid(ctx: EngineContext, s: GameState, o: TradeOffer): boolean {
  if (s.players[o.from]!.bankrupt || s.players[o.to]!.bankrupt) return false;
  if (offerFingerprint(s, o) !== o.fingerprint) return false;
  return checkSideAssets(ctx, s, o.from, o.give) === null && checkSideAssets(ctx, s, o.to, o.take) === null;
}

/**
 * Settle an accepted offer. Returns the mortgaged deeds each side received so
 * the caller can open fee decisions under a variant profile.
 */
export function settleOffer(ctx: EngineContext, s: GameState, o: TradeOffer, ev: GameEvent[]): Map<Seat, SpaceIdx[]> {
  const received = new Map<Seat, SpaceIdx[]>();
  const move = (from: Seat, to: Seat, side: TradeSide): void => {
    if (side.cash > 0) transfer(s, from, to, side.cash, 'trade', ev);
    for (const i of side.spaces) {
      const pr = s.props[i]!;
      pr.owner = to;
      if (pr.mortgaged) {
        const list = received.get(to) ?? [];
        list.push(i);
        received.set(to, list);
      }
    }
    for (const c of side.cards) {
      const fp = player(s, from);
      fp.cards.splice(fp.cards.indexOf(c), 1);
      player(s, to).cards.push(c);
    }
  };
  move(o.from, o.to, o.give);
  move(o.to, o.from, o.take);
  ev.push({ e: 'trade', id: o.id, from: o.from, to: o.to, give: o.give, take: o.take });
  return received;
}

/** Total transfer fee a seat would owe on mortgaged deeds it receives. */
export function feeOwed(ctx: EngineContext, spaces: SpaceIdx[]): number {
  let t = 0;
  for (const i of spaces) t += transferFee(ctx.r, propertyDef(ctx.b, i).mortgage);
  return t;
}
