// G02: movement, salary, doubles and jail, using loaded dice.
import { describe, expect, it } from 'vitest';
import { checkInvariants, validate } from '../src/index.ts';
import { act, ctx, giveCard, idx, own, playing, rigDice, rollWith, setCash, stackDeck, topFrame } from './helpers.ts';

describe('order of play', () => {
  it('highest roller starts and play moves to increasing seat index', () => {
    const s = playing(4);
    expect(s.status).toBe('playing');
    expect(s.order).toEqual([0, 1, 2, 3]);
    expect(s.active).toBe(0);
  });

  it('re-rolls a tie among the highest only', async () => {
    const { newGame, apply } = await import('../src/index.ts');
    const s = newGame(ctx, { seats: [{ name: 'a' }, { name: 'b' }, { name: 'c' }], seed: 'x' });
    rigDice(s, [5, 5]);
    apply(ctx, s, 0, { t: 'rollOrder' });
    rigDice(s, [6, 4]);
    apply(ctx, s, 1, { t: 'rollOrder' });
    rigDice(s, [1, 2]);
    const ev = apply(ctx, s, 2, { t: 'rollOrder' });
    expect(ev.some((e) => e.e === 'orderTie')).toBe(true);
    expect(validate(ctx, s, 2, { t: 'rollOrder' })).not.toBeNull();
    rigDice(s, [1, 1]);
    apply(ctx, s, 0, { t: 'rollOrder' });
    rigDice(s, [3, 3]);
    apply(ctx, s, 1, { t: 'rollOrder' });
    expect(s.order).toEqual([1, 2, 0]);
    expect(s.active).toBe(1);
  });
});

describe('movement and salary', () => {
  it('pays salary when passing the start space', () => {
    const s = playing(2);
    s.players[0]!.pos = 36;
    const before = s.players[0]!.cash;
    const ev = rollWith(s, [3, 2]); // 36 -> 41 = 1 (Kelp Row)
    expect(s.players[0]!.pos).toBe(1);
    expect(ev.some((e) => e.e === 'salary')).toBe(true);
    expect(s.players[0]!.cash).toBe(before + 200);
  });

  it('pays salary exactly once when landing on the start space', () => {
    const s = playing(2);
    s.players[0]!.pos = 35;
    own(s, 1, ['skyline-cable']);
    const before = s.players[0]!.cash;
    rollWith(s, [2, 3]);
    expect(s.players[0]!.pos).toBe(0);
    expect(s.players[0]!.cash).toBe(before + 200);
  });

  it('does not pay salary for a move that does not wrap', () => {
    const s = playing(2);
    const ev = rollWith(s, [1, 2]); // 0 -> 3 Gull Lane
    expect(ev.some((e) => e.e === 'salary')).toBe(false);
    expect(topFrame(s)?.k).toBe('buy');
  });
});

describe('doubles', () => {
  it('grants another roll after doubles and forbids ending the turn', () => {
    const s = playing(2);
    rollWith(s, [2, 2]); // to 4, Dock Levy: pay 200
    expect(s.active).toBe(0);
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'pre' });
    expect(validate(ctx, s, 0, { t: 'endTurn' })?.code).toBe('mustRoll');
    rollWith(s, [1, 2]);
    expect(topFrame(s)?.k === 'buy' || (topFrame(s) as { step?: string }).step === 'post').toBe(true);
  });

  it('sends a player to jail on the third consecutive doubles without moving', () => {
    const s = playing(2);
    s.players[0]!.pos = 10;
    rollWith(s, [1, 1]); // 12 Tidal Power
    if (topFrame(s)?.k === 'buy') act(s, 0, { t: 'decline' });
    while (topFrame(s)?.k === 'auction') {
      const f = topFrame(s) as { bidders: number[]; passed: number[]; leader: number };
      const q = f.bidders.find((b) => b !== f.leader && !f.passed.includes(b))!;
      act(s, q, { t: 'pass' });
    }
    rollWith(s, [2, 2]); // 16 Spice Yard
    if (topFrame(s)?.k === 'buy') act(s, 0, { t: 'decline' });
    while (topFrame(s)?.k === 'auction') {
      const f = topFrame(s) as { bidders: number[]; passed: number[]; leader: number };
      const q = f.bidders.find((b) => b !== f.leader && !f.passed.includes(b))!;
      act(s, q, { t: 'pass' });
    }
    const pos = s.players[0]!.pos;
    const ev = rollWith(s, [3, 3]);
    expect(ev.some((e) => e.e === 'jail' && e.reason === 'doubles')).toBe(true);
    expect(s.players[0]!.pos).toBe(ctx.b.jail);
    expect(s.players[0]!.inJail).toBe(true);
    expect(ev.some((e) => e.e === 'move' && e.via === 'roll')).toBe(false);
    expect(pos).toBe(16);
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'post' });
  });
});

describe('jail', () => {
  function jailed() {
    const s = playing(2);
    s.players[0]!.pos = ctx.b.jail;
    s.players[0]!.inJail = true;
    return s;
  }

  it('landing on the go-to-jail space jails without salary and ends the turn even after doubles', () => {
    const s = playing(2);
    s.players[0]!.pos = 26;
    const before = s.players[0]!.cash;
    const ev = rollWith(s, [2, 2]); // 26 -> 30
    expect(ev.some((e) => e.e === 'jail' && e.reason === 'space')).toBe(true);
    expect(s.players[0]!.cash).toBe(before);
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'post' });
  });

  it('pay the fine at the start of the turn, then roll and move as normal including an extra roll on doubles', () => {
    const s = jailed();
    act(s, 0, { t: 'payJailFine' });
    expect(s.players[0]!.cash).toBe(1450);
    expect(s.players[0]!.inJail).toBe(false);
    rollWith(s, [3, 3]); // 16
    expect(s.players[0]!.pos).toBe(16);
    if (topFrame(s)?.k === 'buy') act(s, 0, { t: 'buy' });
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'pre' });
  });

  it('a jail card frees the player and returns to the bottom of its own deck', () => {
    const s = jailed();
    giveCard(s, 0, 'C05');
    act(s, 0, { t: 'useJailCard' });
    expect(s.players[0]!.inJail).toBe(false);
    expect(s.decks.commons.queue[s.decks.commons.queue.length - 1]).toBe('C05');
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('rolling doubles frees the player, moves by that roll and ends the turn', () => {
    const s = jailed();
    rollWith(s, [4, 4]); // 18 Weavers Row
    expect(s.players[0]!.inJail).toBe(false);
    expect(s.players[0]!.pos).toBe(18);
    if (topFrame(s)?.k === 'buy') act(s, 0, { t: 'buy' });
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'post' });
  });

  it('a failed attempt keeps the player in jail; options are only at the start of the turn', () => {
    const s = jailed();
    rollWith(s, [1, 2]);
    expect(s.players[0]!.inJail).toBe(true);
    expect(s.players[0]!.jailAttempts).toBe(1);
    expect(validate(ctx, s, 0, { t: 'payJailFine' })?.code).toBe('alreadyRolled');
    expect(topFrame(s)).toMatchObject({ k: 'turn', step: 'post' });
  });

  it('after the third failed attempt the fine is paid and the last roll moves the player', () => {
    const s = jailed();
    s.players[0]!.jailAttempts = 2;
    const ev = rollWith(s, [1, 3]); // 14 Rope Street
    expect(ev.some((e) => e.e === 'transfer' && e.reason === 'jailFine' && e.amount === 50)).toBe(true);
    expect(s.players[0]!.pos).toBe(14);
    expect(s.players[0]!.inJail).toBe(false);
  });

  it('if the forced fine cannot be paid, a debt opens and the move happens after it is settled', () => {
    const s = jailed();
    s.players[0]!.jailAttempts = 2;
    setCash(s, 0, 20);
    own(s, 0, ['kelp-row']);
    rollWith(s, [2, 5]); // 17 Commons after fine
    expect(topFrame(s)).toMatchObject({ k: 'debt', debtor: 0, amount: 50 });
    expect(s.players[0]!.pos).toBe(ctx.b.jail);
    act(s, 0, { t: 'mortgage', space: idx('kelp-row') });
    stackDeck(s, 'commons', 'C08');
    act(s, 0, { t: 'payDebt' });
    expect(s.players[0]!.pos).toBe(17);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('a jailed player still collects rent and can bid in auctions', () => {
    const s = jailed();
    own(s, 0, ['ferry-steps']);
    rollWith(s, [1, 2]); // stays in jail
    act(s, 0, { t: 'endTurn' });
    expect(s.active).toBe(1);
    s.players[1]!.pos = 3;
    const before = s.players[0]!.cash;
    rollWith(s, [1, 2]); // 6 Ferry Steps owned by 0
    expect(s.players[0]!.cash).toBe(before + 6);
    act(s, 1, { t: 'endTurn' });
    rollWith(s, [1, 2]); // seat 0 second attempt
    act(s, 0, { t: 'endTurn' });
    s.players[1]!.pos = 0;
    rollWith(s, [1, 2]); // 3 Gull Lane
    act(s, 1, { t: 'decline' });
    expect(topFrame(s)?.k).toBe('auction');
    expect(validate(ctx, s, 0, { t: 'bid', amount: 10 })).toBeNull();
  });
});
