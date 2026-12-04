// G03/G04: purchase, rent, tax, and auctions with exact eligibility and timing.
import { describe, expect, it } from 'vitest';
import { checkInvariants, rentFor, validate } from '../src/index.ts';
import type { GameState } from '../src/index.ts';
import { act, ctx, idx, own, playing, rollWith, setCash, topFrame } from './helpers.ts';

function passAll(s: GameState) {
  for (; ;) {
    const f = topFrame(s);
    if (f?.k !== 'auction') return;
    const q = f.bidders.find((b) => b !== f.leader && !f.passed.includes(b));
    if (q === undefined) return;
    act(s, q, { t: 'pass' });
  }
}

describe('purchase and rent', () => {
  it('buying pays the list price to the bank and transfers the deed', () => {
    const s = playing(2);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'buy' });
    expect(s.props[3]!.owner).toBe(0);
    expect(s.players[0]!.cash).toBe(1440);
    expect(s.bank.received).toBe(60);
  });

  it('street rent doubles on a full set, also when another street of the set is mortgaged', () => {
    const s = playing(2);
    own(s, 1, ['ferry-steps', 'netmaker-street', 'pier-walk']);
    expect(rentFor(ctx, s, idx('ferry-steps'), 7, 'none')).toBe(12);
    s.props[idx('pier-walk')]!.mortgaged = true;
    expect(rentFor(ctx, s, idx('ferry-steps'), 7, 'none')).toBe(12);
    expect(rentFor(ctx, s, idx('pier-walk'), 7, 'none')).toBe(0);
    s.props[idx('pier-walk')]!.owner = 0;
    s.props[idx('pier-walk')]!.mortgaged = false;
    expect(rentFor(ctx, s, idx('ferry-steps'), 7, 'none')).toBe(6);
  });

  it('house and hotel rents follow the deed', () => {
    const s = playing(2);
    own(s, 1, ['anvil-street', 'bellows-lane', 'forge-square']);
    for (const [lvl, rent] of [[1, 90], [2, 250], [3, 700], [4, 875], [5, 1050]] as const) {
      s.props[idx('anvil-street')]!.level = lvl;
      expect(rentFor(ctx, s, idx('anvil-street'), 2, 'none')).toBe(rent);
    }
  });

  it('transit rent counts every transit the owner holds, mortgaged ones included', () => {
    const s = playing(2);
    own(s, 1, ['north-ferry', 'canal-tram', 'harbor-rail']);
    s.props[idx('harbor-rail')]!.mortgaged = true;
    expect(rentFor(ctx, s, idx('north-ferry'), 2, 'none')).toBe(100);
    own(s, 1, ['skyline-cable']);
    expect(rentFor(ctx, s, idx('north-ferry'), 2, 'none')).toBe(200);
  });

  it('utility rent is 4x with one and 10x with both', () => {
    const s = playing(2);
    own(s, 1, ['tidal-power']);
    expect(rentFor(ctx, s, idx('tidal-power'), 9, 'none')).toBe(36);
    own(s, 1, ['reservoir']);
    expect(rentFor(ctx, s, idx('tidal-power'), 9, 'none')).toBe(90);
  });

  it('landing on a utility after a roll uses that roll', () => {
    const s = playing(2);
    own(s, 1, ['tidal-power']);
    s.players[0]!.pos = 5;
    rollWith(s, [3, 4]); // 12
    expect(s.players[1]!.cash).toBe(1500 + 28);
  });

  it('no rent on a mortgaged property or your own property', () => {
    const s = playing(2);
    own(s, 1, ['gull-lane']);
    s.props[3]!.mortgaged = true;
    rollWith(s, [1, 2]);
    expect(s.players[0]!.cash).toBe(1500);
    act(s, 0, { t: 'endTurn' });
    own(s, 1, ['ferry-steps']);
    s.players[1]!.pos = 3;
    rollWith(s, [1, 2]);
    expect(s.players[1]!.cash).toBe(1500);
  });

  it('tax spaces pay the bank the printed amount and the rest space pays nothing', () => {
    const s = playing(2);
    rollWith(s, [1, 3]);
    expect(s.players[0]!.cash).toBe(1300);
    act(s, 0, { t: 'endTurn' });
    s.players[1]!.pos = 15;
    rollWith(s, [2, 3]); // 20 Plaza
    expect(s.players[1]!.cash).toBe(1500);
    expect(s.bank.received).toBe(200);
  });
});

describe('auctions', () => {
  it('declining opens an auction for every solvent player including the decliner', () => {
    const s = playing(3);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    const f = topFrame(s);
    expect(f).toMatchObject({ k: 'auction', reason: 'declined', item: { kind: 'deed', space: 3 } });
    expect((f as { bidders: number[] }).bidders.sort()).toEqual([0, 1, 2]);
  });

  it('enforces the opening bid, the increment, cash limits and no bidding against yourself', () => {
    const s = playing(3);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    expect(validate(ctx, s, 1, { t: 'bid', amount: 9 })?.code).toBe('bidTooLow');
    act(s, 1, { t: 'bid', amount: 10 });
    expect(validate(ctx, s, 1, { t: 'bid', amount: 20 })?.code).toBe('alreadyLeading');
    expect(validate(ctx, s, 2, { t: 'bid', amount: 10 })?.code).toBe('bidTooLow');
    expect(validate(ctx, s, 2, { t: 'bid', amount: 11 })).toBeNull();
    expect(validate(ctx, s, 2, { t: 'bid', amount: 1501 })?.code).toBe('bidAboveCash');
    expect(validate(ctx, s, 2, { t: 'bid', amount: 10.5 })?.code).toBe('badParameter');
  });

  it('a new bid reopens the auction for players who had passed', () => {
    const s = playing(3);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    act(s, 0, { t: 'pass' });
    act(s, 1, { t: 'bid', amount: 15 });
    expect(validate(ctx, s, 0, { t: 'bid', amount: 16 })).toBeNull();
    act(s, 2, { t: 'pass' });
    act(s, 0, { t: 'bid', amount: 40 });
    act(s, 1, { t: 'pass' });
    act(s, 2, { t: 'pass' });
    expect(s.props[3]!.owner).toBe(0);
    expect(s.players[0]!.cash).toBe(1460);
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'post' });
  });

  it('no bids leaves the deed with the bank at no cost', () => {
    const s = playing(3);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    passAll(s);
    expect(s.props[3]!.owner).toBe(-1);
    expect(s.players.map((p) => p.cash)).toEqual([1500, 1500, 1500]);
  });

  it('players who cannot reach the next bid even by liquidating are passed automatically', () => {
    const s = playing(3);
    setCash(s, 2, 5);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    const f = topFrame(s) as { passed: number[] };
    expect(f.passed).toContain(2);
    expect(validate(ctx, s, 2, { t: 'pass' })?.code).toBe('alreadyPassed');
  });

  it('a bidder may mortgage during the auction to fund a higher bid but may not spend', () => {
    const s = playing(3);
    setCash(s, 1, 20);
    own(s, 1, ['kelp-row']);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    act(s, 2, { t: 'bid', amount: 25 });
    expect(validate(ctx, s, 1, { t: 'bid', amount: 26 })?.code).toBe('bidAboveCash');
    act(s, 1, { t: 'mortgage', space: idx('kelp-row') });
    expect(validate(ctx, s, 1, { t: 'bid', amount: 26 })).toBeNull();
    expect(validate(ctx, s, 1, { t: 'unmortgage', space: idx('kelp-row') })?.code).toBe('wrongPhase');
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('bank bankruptcy cancels mortgages and auctions every returned deed in board order', () => {
    const s = playing(3);
    own(s, 1, ['ferry-steps', 'kelp-row']);
    s.props[idx('ferry-steps')]!.mortgaged = true;
    setCash(s, 1, 10);
    rollWith(s, [1, 2]);
    act(s, 0, { t: 'decline' });
    passAll(s);
    act(s, 0, { t: 'endTurn' });
    rollWith(s, [1, 3]); // seat 1 to Dock Levy, owes 200, can raise only 40
    expect(topFrame(s)).toMatchObject({ k: 'debt', debtor: 1, creditor: -1, amount: 200 });
    act(s, 1, { t: 'bankrupt' });
    expect(s.players[1]!.bankrupt).toBe(true);
    expect(topFrame(s)).toMatchObject({ k: 'auction', reason: 'bankruptcy', item: { space: idx('kelp-row') } });
    expect(s.props[idx('ferry-steps')]).toEqual({ owner: -1, mortgaged: false, level: 0 });
    expect((topFrame(s) as { bidders: number[] }).bidders.sort()).toEqual([0, 2]);
    act(s, 2, { t: 'bid', amount: 10 });
    act(s, 0, { t: 'pass' });
    expect(s.props[idx('kelp-row')]!.owner).toBe(2);
    expect(topFrame(s)).toMatchObject({ k: 'auction', item: { space: idx('ferry-steps') } });
    passAll(s);
    expect(s.active).toBe(2);
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'pre' });
    expect(checkInvariants(ctx, s)).toEqual([]);
  });
});
