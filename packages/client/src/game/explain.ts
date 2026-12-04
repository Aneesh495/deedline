// Explanations for disabled controls and readable event lines.
//
// The client only holds the seat projection. To explain why a command is
// not allowed, it builds an observation-consistent state (the hidden deck
// order is irrelevant to legality) and asks the engine's validator, so the
// reason shown is the engine's own reason, not a second copy of the rules.

import { determinize } from '@deedline/agents';
import type { Action, EngineContext, GameEvent, GameState, Observation, Seat } from '@deedline/engine';
import { BANK, Rng, propertyDef, validate } from '@deedline/engine';
import type { Key } from '../i18n/index.ts';
import { money, t } from '../i18n/index.ts';

let cache: { obs: Observation; state: GameState } | null = null;

function stateFor(ctx: EngineContext, obs: Observation): GameState {
  if (cache && cache.obs === obs) return cache.state;
  const state = determinize(ctx.b, obs, new Rng(`explain:${obs.seq}`));
  cache = { obs, state };
  return state;
}

/** Null when legal, otherwise the localized reason. */
export function whyNot(ctx: EngineContext, obs: Observation, seat: Seat | null, a: Action): string | null {
  if (seat === null) return t('reason.notYourDecision');
  const v = validate(ctx, stateFor(ctx, obs), seat, a);
  if (!v) return null;
  const params: Record<string, string | number> = { ...(v.params ?? {}) };
  for (const k of ['need', 'cash', 'min', 'value'] as const) if (typeof params[k] === 'number') params[k] = money(params[k] as number);
  return t(`reason.${v.code}` as Key, params);
}

export function reasonText(code: string, params?: Record<string, number | string>): string {
  const p: Record<string, string | number> = { ...(params ?? {}) };
  for (const k of ['need', 'cash', 'min', 'value'] as const) if (typeof p[k] === 'number') p[k] = money(p[k] as number);
  const key = `reason.${code}` as Key;
  const s = t(key, p);
  return s === key ? code : s;
}

export function seatName(obs: Observation, seat: number): string {
  if (seat === BANK) return t('common.bank');
  return obs.players[seat]?.name.replace(/#\d+$/, '') ?? `Seat ${seat + 1}`;
}

export function spaceName(ctx: EngineContext, i: number): string {
  return ctx.b.config.spaces[i]?.name ?? `#${i}`;
}

/** One log line for an event, or null for events that are not worth a line. */
export function describe(ctx: EngineContext, obs: Observation, ev: GameEvent): string | null {
  const n = (s: number) => seatName(obs, s);
  const sp = (i: number) => spaceName(ctx, i);
  const m = (x: number) => money(x, ctx.b.config.currency.symbol);
  const item = (it: { kind: 'deed'; space: number } | { kind: 'building'; type: 'house' | 'hotel' }) =>
    it.kind === 'deed' ? sp(it.space) : t(it.type === 'house' ? 'auction.house' : 'auction.hotel');
  switch (ev.e) {
    case 'orderRoll':
      return t('ev.orderRoll', { name: n(ev.seat), d1: ev.d[0], d2: ev.d[1] });
    case 'orderTie':
      return t('ev.orderTie', { names: ev.seats.map(n).join(', ') });
    case 'orderDecided':
      return t('ev.orderDecided', { name: n(ev.order[0]!) });
    case 'turn':
      return null;
    case 'dice':
      return t(ev.purpose === 'utility' ? 'ev.diceUtility' : 'ev.dice', { name: n(ev.seat), d1: ev.d[0], d2: ev.d[1] });
    case 'move':
      return ev.via === 'jail' ? null : t('ev.move', { name: n(ev.seat), space: sp(ev.to) });
    case 'salary':
      return t('ev.salary', { name: n(ev.seat), amount: m(ev.amount) });
    case 'transfer':
      if (ev.reason === 'rent') return t('ev.rent', { from: n(ev.from), to: n(ev.to), amount: m(ev.amount) });
      if (ev.reason === 'tax' || ev.reason === 'card' || ev.reason === 'repairs' || ev.reason === 'jailFine') {
        if (ev.to === BANK) return t('ev.tax', { from: n(ev.from), amount: m(ev.amount) });
        if (ev.from !== BANK) return t('ev.transfer', { from: n(ev.from), to: n(ev.to), amount: m(ev.amount) });
      }
      return null;
    case 'buy':
      return t('ev.buy', { name: n(ev.seat), space: sp(ev.space), price: m(ev.price) });
    case 'auctionStart':
      return t('ev.auctionStart', { item: item(ev.item) });
    case 'bid':
      return t('ev.bid', { name: n(ev.seat), amount: m(ev.amount) });
    case 'pass':
      return ev.auto ? null : t('ev.pass', { name: n(ev.seat) });
    case 'auctionEnd':
      return ev.winner === BANK ? t('ev.auctionNone', { item: item(ev.item) }) : t('ev.auctionWon', { name: n(ev.winner), item: item(ev.item), amount: m(ev.amount) });
    case 'card': {
      const text = ctx.b.cards.get(ev.card)?.def.text ?? ev.card;
      return t('ev.card', { name: n(ev.seat), text });
    }
    case 'jail':
      return t('ev.jail', { name: n(ev.seat) });
    case 'jailFree':
      return t('ev.jailFree', { name: n(ev.seat) });
    case 'jailStay':
      return t('ev.jailStay', { name: n(ev.seat) });
    case 'build':
      return t('ev.build', { name: n(ev.seat), space: sp(ev.space) });
    case 'sell':
      return t('ev.sell', { name: n(ev.seat), space: sp(ev.space) });
    case 'mortgage':
      return t('ev.mortgage', { name: n(ev.seat), space: sp(ev.space), amount: m(ev.amount) });
    case 'unmortgage':
      return t('ev.unmortgage', { name: n(ev.seat), space: sp(ev.space) });
    case 'debt':
      return t('ev.debt', { name: n(ev.seat), amount: m(ev.amount) });
    case 'debtPaid':
      return t('ev.debtPaid', { name: n(ev.seat), amount: m(ev.amount) });
    case 'bankrupt':
      return t('ev.bankrupt', { name: n(ev.seat) });
    case 'offer':
      return t('ev.offer', { from: n(ev.from), to: n(ev.to) });
    case 'offerClosed':
      return t('ev.offerClosed', { result: ev.result });
    case 'trade':
      return t('ev.trade', { from: n(ev.from), to: n(ev.to) });
    case 'shortage':
      return t('ev.shortage');
    case 'shortageResult':
      return t('ev.shortageResult', { result: ev.contested ? 'auction' : 'built at list price' });
    case 'place':
      return t('ev.place', { name: n(ev.seat), type: ev.type, space: sp(ev.space), price: m(ev.price) });
    case 'gameOver':
      return t('ev.gameOver', { name: n(ev.winner) });
    case 'capped':
      return t('ev.capped');
    case 'resign':
      return t('ev.resign', { name: n(ev.seat) });
    default:
      return null;
  }
}

/** Rent a visitor would pay on space i right now, for display. */
export function currentRent(ctx: EngineContext, obs: Observation, i: number): number {
  const pr = obs.props[i];
  if (!pr || pr.owner === BANK || pr.mortgaged) return 0;
  const def = propertyDef(ctx.b, i);
  if (def.kind === 'street') {
    if (pr.level > 0) return def.rents[pr.level]!;
    const full = ctx.b.groupStreets.get(def.group)!.every((j) => obs.props[j]!.owner === pr.owner);
    return def.rents[0] * (full ? ctx.r.rent.fullSetMultiplier : 1);
  }
  if (def.kind === 'transit') {
    const n = ctx.b.transit.filter((j) => obs.props[j]!.owner === pr.owner).length;
    return def.rents[n - 1]!;
  }
  const n = ctx.b.utilities.filter((j) => obs.props[j]!.owner === pr.owner).length;
  return def.multipliers[n - 1]! * 7;
}
