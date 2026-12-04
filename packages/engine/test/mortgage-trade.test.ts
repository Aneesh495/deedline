// G06: mortgages, trades, consent, stale and duplicate commands, and the
// labeled transfer-fee variant.
import { describe, expect, it } from 'vitest';
import { HARBOR, VARIANT_TRANSFER_FEE, apply, checkInvariants, makeContext, validate } from '../src/index.ts';
import type { Action } from '../src/index.ts';
import { act, ctx, giveCard, idx, own, playing, rollWith, setCash, topFrame } from './helpers.ts';

const side = (cash = 0, spaces: number[] = [], cards: string[] = []) => ({ cash, spaces, cards });

describe('mortgages', () => {
  it('mortgaging pays the mortgage value; lifting costs the printed unmortgage cost', () => {
    const s = playing(2);
    own(s, 0, ['crown-promenade']);
    act(s, 0, { t: 'mortgage', space: idx('crown-promenade') });
    expect(s.players[0]!.cash).toBe(1700);
    expect(validate(ctx, s, 0, { t: 'mortgage', space: idx('crown-promenade') })?.code).toBe('alreadyMortgaged');
    act(s, 0, { t: 'unmortgage', space: idx('crown-promenade') });
    expect(s.players[0]!.cash).toBe(1700 - 220);
  });

  it('a street cannot be mortgaged while any street in its set has buildings', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row', 'gull-lane']);
    s.props[idx('gull-lane')]!.level = 1;
    s.bank.houses -= 1;
    expect(validate(ctx, s, 0, { t: 'mortgage', space: idx('kelp-row') })?.code).toBe('buildingsInSet');
  });

  it('lifting a mortgage needs the full unmortgage cost in cash', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row']);
    s.props[idx('kelp-row')]!.mortgaged = true;
    setCash(s, 0, 32);
    expect(validate(ctx, s, 0, { t: 'unmortgage', space: idx('kelp-row') })).toMatchObject({ code: 'insufficientCash', params: { need: 1 } });
  });
});

describe('trades', () => {
  it('requires at least one deed or card and rejects cash-only transfers', () => {
    const s = playing(2);
    expect(validate(ctx, s, 0, { t: 'propose', to: 1, give: side(100), take: side() })?.code).toBe('offerEmpty');
  });

  it('settles a multi-part offer only on the recipient\'s explicit acceptance', () => {
    const s = playing(3);
    own(s, 0, ['kelp-row', 'north-ferry']);
    own(s, 1, ['gull-lane']);
    giveCard(s, 1, 'C05');
    act(s, 0, { t: 'propose', to: 1, give: side(50, [idx('north-ferry')]), take: side(0, [idx('gull-lane')], ['C05']) });
    expect(s.offers.length).toBe(1);
    expect(validate(ctx, s, 2, { t: 'respond', offer: 1, accept: true })?.code).toBe('offerNotYours');
    act(s, 1, { t: 'respond', offer: 1, accept: true });
    expect(s.props[idx('gull-lane')]!.owner).toBe(0);
    expect(s.props[idx('north-ferry')]!.owner).toBe(1);
    expect(s.players[0]!.cards).toEqual(['C05']);
    expect(s.players.map((p) => p.cash)).toEqual([1450, 1550, 1500]);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('a duplicate acceptance of the same offer is rejected', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row']);
    act(s, 0, { t: 'propose', to: 1, give: side(0, [idx('kelp-row')]), take: side(60) });
    act(s, 1, { t: 'respond', offer: 1, accept: true });
    expect(validate(ctx, s, 1, { t: 'respond', offer: 1, accept: true })?.code).toBe('offerUnknown');
  });

  it('streets with buildings anywhere in their set cannot be traded', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row', 'gull-lane']);
    s.props[idx('gull-lane')]!.level = 1;
    s.bank.houses -= 1;
    expect(validate(ctx, s, 0, { t: 'propose', to: 1, give: side(0, [idx('kelp-row')]), take: side(10) })?.code).toBe('buildingsInSet');
  });

  it('voids an offer as stale when a named asset changes before the answer', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row']);
    act(s, 0, { t: 'propose', to: 1, give: side(0, [idx('kelp-row')]), take: side(100) });
    const ev = apply(ctx, s, 0, { t: 'mortgage', space: idx('kelp-row') });
    expect(ev.some((e) => e.e === 'offerClosed' && e.result === 'stale')).toBe(true);
    expect(s.offers).toEqual([]);
    expect(validate(ctx, s, 1, { t: 'respond', offer: 1, accept: true })?.code).toBe('offerUnknown');
  });

  it('voids an offer when the proposer can no longer cover the cash', () => {
    const s = playing(2);
    own(s, 1, ['gull-lane']);
    act(s, 0, { t: 'propose', to: 1, give: side(1400), take: side(0, [idx('gull-lane')]) });
    rollWith(s, [1, 3]); // Dock Levy 200: seat 0 now has 1300
    expect(s.offers).toEqual([]);
  });

  it('a counter-offer closes the original as declined', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row']);
    own(s, 1, ['gull-lane']);
    act(s, 0, { t: 'propose', to: 1, give: side(0, [idx('kelp-row')]), take: side(0, [idx('gull-lane')]) });
    const ev = apply(ctx, s, 1, { t: 'propose', to: 0, give: side(0, [idx('gull-lane')]), take: side(40, [idx('kelp-row')]), counterTo: 1 });
    expect(ev.some((e) => e.e === 'offerClosed' && e.id === 1 && e.result === 'declined')).toBe(true);
    expect(s.offers.map((o) => o.id)).toEqual([2]);
  });

  it('offers expire after the configured number of turns', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row']);
    act(s, 0, { t: 'propose', to: 1, give: side(0, [idx('kelp-row')]), take: side(10) });
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    act(s, 0, { t: 'pass' });
    act(s, 1, { t: 'pass' });
    act(s, 0, { t: 'endTurn' });
    expect(s.offers.length).toBe(1);
    rollWith(s, [2, 3]);
    if (topFrame(s)?.k === 'buy') act(s, 1, { t: 'buy' });
    act(s, 1, { t: 'endTurn' });
    expect(s.offers.length).toBe(0);
  });

  it('a mortgaged deed changes hands without a fee in the classic profile and can be lifted later', () => {
    const s = playing(2);
    own(s, 0, ['crown-promenade']);
    s.props[idx('crown-promenade')]!.mortgaged = true;
    act(s, 0, { t: 'propose', to: 1, give: side(0, [idx('crown-promenade')]), take: side(100) });
    act(s, 1, { t: 'respond', offer: 1, accept: true });
    expect(s.props[idx('crown-promenade')]).toMatchObject({ owner: 1, mortgaged: true });
    expect(topFrame(s)?.k).toBe('turn');
    expect(s.players[1]!.cash).toBe(1400);
    act(s, 1, { t: 'unmortgage', space: idx('crown-promenade') });
    expect(s.players[1]!.cash).toBe(1180);
  });

  it('variant profile: the new owner of a mortgaged deed pays 10% or lifts the mortgage at once', () => {
    const c = makeContext(HARBOR, VARIANT_TRANSFER_FEE);
    const s = playing(2, 'variant', {}, c);
    own(s, 0, ['crown-promenade', 'lookout-heights'], c);
    s.props[idx('crown-promenade', c)]!.mortgaged = true;
    s.props[idx('lookout-heights', c)]!.mortgaged = true;
    apply(c, s, 0, { t: 'propose', to: 1, give: side(0, [idx('crown-promenade', c), idx('lookout-heights', c)]), take: side(10) });
    apply(c, s, 1, { t: 'respond', offer: 1, accept: true });
    expect(s.stack[s.stack.length - 1]).toMatchObject({ k: 'transferFee', seat: 1 });
    apply(c, s, 1, { t: 'feeChoice', space: idx('crown-promenade', c), unmortgage: false });
    expect(s.players[1]!.cash).toBe(1490 - 20);
    apply(c, s, 1, { t: 'feeChoice', space: idx('lookout-heights', c), unmortgage: true });
    expect(s.players[1]!.cash).toBe(1470 - 193);
    expect(s.stack[s.stack.length - 1]?.k).toBe('turn');
    expect(checkInvariants(c, s)).toEqual([]);
  });

  it('during a debt, deals with the debtor may only bring cash in', () => {
    const s = playing(2);
    own(s, 0, ['kelp-row']);
    own(s, 1, ['gull-lane']);
    setCash(s, 0, 100);
    rollWith(s, [1, 3]); // Dock Levy 200
    expect(topFrame(s)).toMatchObject({ k: 'debt', debtor: 0 });
    const giveCash: Action = { t: 'propose', to: 1, give: side(50, [idx('kelp-row')]), take: side(0, [idx('gull-lane')]) };
    expect(validate(ctx, s, 0, giveCash)?.code).toBe('offerDuringDebt');
    act(s, 0, { t: 'propose', to: 1, give: side(0, [idx('kelp-row')]), take: side(120) });
    act(s, 1, { t: 'respond', offer: 1, accept: true });
    act(s, 0, { t: 'payDebt' });
    expect(s.players[0]!.cash).toBe(20);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });
});
