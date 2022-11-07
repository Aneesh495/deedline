// G07/G08: bankruptcy to a creditor and to the bank, chained obligations,
// conservation of money, deeds, buildings and cards, and the last solvent
// player winning.
import { describe, expect, it } from 'vitest';
import { HARBOR, VARIANT_TRANSFER_FEE, apply, checkInvariants, makeContext, validate } from '../src/index.ts';
import { act, ctx, giveCard, idx, own, playing, rollWith, setCash, topFrame } from './helpers.ts';

describe('bankruptcy to a creditor', () => {
  it('transfers everything after liquidation and the last solvent seat wins', () => {
    const s = playing(2);
    own(s, 1, ['fern-avenue', 'willow-crescent', 'glasshouse-park']);
    s.props[idx('glasshouse-park')]!.level = 5;
    s.props[idx('fern-avenue')]!.level = 4;
    s.props[idx('willow-crescent')]!.level = 4;
    s.bank.houses -= 8;
    s.bank.hotels -= 1;
    own(s, 0, ['kelp-row', 'gull-lane', 'north-ferry']);
    s.props[idx('kelp-row')]!.level = 2;
    s.props[idx('gull-lane')]!.level = 2;
    s.bank.houses -= 4;
    giveCard(s, 0, 'F09');
    setCash(s, 0, 100);
    s.players[0]!.pos = 31;
    rollWith(s, [1, 2]); // 34 Glasshouse Park hotel: 1400 rent
    expect(topFrame(s)).toMatchObject({ k: 'debt', debtor: 0, creditor: 1, amount: 1400 });
    // Liquidation: 100 cash + 4 houses * 25 + mortgages 30 + 30 + 100 = 360 < 1400.
    expect(validate(ctx, s, 0, { t: 'bankrupt' })).toBeNull();
    const ev = apply(ctx, s, 0, { t: 'bankrupt' });
    expect(ev.some((e) => e.e === 'bankrupt' && e.creditor === 1)).toBe(true);
    expect(s.status).toBe('finished');
    expect(s.winner).toBe(1);
    expect(s.players[1]!.cash).toBe(1500 + 360);
    for (const k of ['kelp-row', 'gull-lane', 'north-ferry']) expect(s.props[idx(k)]).toEqual({ owner: 1, mortgaged: true, level: 0 });
    expect(s.players[1]!.cards).toEqual(['F09']);
    expect(s.bank.houses).toBe(32 - 8);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('refuses bankruptcy while the debt can still be raised', () => {
    const s = playing(2);
    own(s, 0, ['crown-promenade']);
    setCash(s, 0, 50);
    rollWith(s, [1, 3]);
    expect(validate(ctx, s, 0, { t: 'bankrupt' })?.code).toBe('canStillRaise');
    act(s, 0, { t: 'mortgage', space: idx('crown-promenade') });
    act(s, 0, { t: 'payDebt' });
    expect(s.players[0]!.cash).toBe(50);
  });

  it('in a three-player game play continues with the next solvent seat', () => {
    const s = playing(3);
    own(s, 2, ['gull-lane']);
    setCash(s, 0, 1);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'bankrupt' });
    expect(s.status).toBe('playing');
    expect(s.active).toBe(1);
    expect(s.eliminated).toEqual([0]);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });
});

describe('chained obligations under the transfer-fee variant', () => {
  it('a creditor who receives mortgaged deeds and cannot pay the fee goes into debt to the bank', () => {
    const c = makeContext(HARBOR, VARIANT_TRANSFER_FEE);
    const s = playing(3, 'chain', {}, c);
    own(s, 0, ['crown-promenade', 'lookout-heights'], c);
    own(s, 1, ['gull-lane'], c);
    s.props[idx('crown-promenade', c)]!.mortgaged = true;
    s.props[idx('lookout-heights', c)]!.mortgaged = true;
    setCash(s, 0, 2);
    setCash(s, 1, 0);
    rollWith(s, [1, 2], [], c); // Gull Lane rent 4 to seat 1
    apply(c, s, 0, { t: 'bankrupt' });
    // Seat 1 received two mortgaged deeds and owes fees of 20 and 18 with 2 in cash.
    expect(s.stack[s.stack.length - 1]).toMatchObject({ k: 'transferFee', seat: 1 });
    apply(c, s, 1, { t: 'feeChoice', space: idx('crown-promenade', c), unmortgage: false });
    expect(s.stack[s.stack.length - 1]).toMatchObject({ k: 'debt', debtor: 1, creditor: -1, amount: 20 });
    apply(c, s, 1, { t: 'mortgage', space: idx('gull-lane', c) });
    apply(c, s, 1, { t: 'payDebt' });
    expect(s.players[1]!.cash).toBe(12);
    // The second fee (ceil of 10% of 175 = 18) cannot be raised: everything is mortgaged.
    apply(c, s, 1, { t: 'feeChoice', space: idx('lookout-heights', c), unmortgage: false });
    expect(s.stack[s.stack.length - 1]).toMatchObject({ k: 'debt', debtor: 1, creditor: -1, amount: 18 });
    apply(c, s, 1, { t: 'bankrupt' });
    expect(s.status).toBe('finished');
    expect(s.winner).toBe(2);
    expect(s.eliminated).toEqual([0, 1]);
    expect(checkInvariants(c, s)).toEqual([]);
  });
});
