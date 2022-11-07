// G02/G03: every card effect family, deck order and chained effects.
import { describe, expect, it } from 'vitest';
import { checkInvariants, validate } from '../src/index.ts';
import { act, ctx, idx, own, playing, rollWith, setCash, stackDeck, topFrame } from './helpers.ts';

// Fortune spaces are 7, 22, 36; Commons spaces are 2, 17, 33.
function drawFortune(cardId: string, from = 4, roll: [number, number] = [1, 2], extra: number[] = []) {
  const s = playing(3);
  s.players[0]!.pos = from;
  stackDeck(s, 'fortune', cardId);
  const ev = rollWith(s, roll, extra);
  return { s, ev };
}

describe('deck mechanics', () => {
  it('returns a drawn card to the bottom and keeps the deck a permutation', () => {
    const { s } = drawFortune('F08');
    const q = s.decks.fortune.queue;
    expect(q[q.length - 1]).toBe('F08');
    expect(q.length).toBe(16);
    expect(s.decks.fortune.unseen).toBe(15);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('a jail card is kept by the player and leaves the deck', () => {
    const { s } = drawFortune('F09');
    expect(s.players[0]!.cards).toEqual(['F09']);
    expect(s.decks.fortune.queue).not.toContain('F09');
    expect(checkInvariants(ctx, s)).toEqual([]);
  });
});

describe('movement cards', () => {
  it('advance to a street collects salary when passing start', () => {
    // From Fortune at 36 to Lamplight Way (11) wraps past start.
    const { s, ev } = drawFortune('F04', 33, [1, 2]);
    expect(s.players[0]!.pos).toBe(11);
    expect(ev.filter((e) => e.e === 'salary').length).toBe(1);
    expect(topFrame(s)?.k).toBe('buy');
  });

  it('advance to the top street does not pass start from any fortune space', () => {
    const { s, ev } = drawFortune('F01', 4, [1, 2]);
    expect(s.players[0]!.pos).toBe(39);
    expect(ev.some((e) => e.e === 'salary')).toBe(false);
  });

  it('advance to start pays salary once', () => {
    const { s } = drawFortune('F02');
    expect(s.players[0]!.pos).toBe(0);
    expect(s.players[0]!.cash).toBe(1700);
  });

  it('nearest transit when owned charges twice the fare for the owner count', () => {
    const s = playing(3);
    own(s, 1, ['canal-tram', 'north-ferry']);
    s.players[0]!.pos = 4;
    stackDeck(s, 'fortune', 'F05');
    rollWith(s, [1, 2]); // 7 -> nearest transit is Canal Tram (15)
    expect(s.players[0]!.pos).toBe(15);
    expect(s.players[0]!.cash).toBe(1500 - 100);
    expect(s.players[1]!.cash).toBe(1600);
  });

  it('nearest transit when unowned offers the purchase, with auction on decline', () => {
    const { s } = drawFortune('F06', 33, [1, 2]); // 36 -> 5 North Ferry, wraps
    expect(s.players[0]!.pos).toBe(5);
    expect(topFrame(s)).toMatchObject({ k: 'buy', space: 5 });
    act(s, 0, { t: 'decline' });
    expect(topFrame(s)).toMatchObject({ k: 'auction', reason: 'declined' });
  });

  it('nearest utility when owned rolls fresh dice and pays ten times regardless of utility count', () => {
    const s = playing(3);
    own(s, 2, ['tidal-power']);
    s.players[0]!.pos = 4;
    stackDeck(s, 'fortune', 'F07');
    const ev = rollWith(s, [1, 2], [6, 5]); // utility roll 11
    expect(s.players[0]!.pos).toBe(12);
    expect(ev.some((e) => e.e === 'dice' && e.purpose === 'utility')).toBe(true);
    expect(s.players[2]!.cash).toBe(1500 + 110);
  });

  it('go back three spaces chains into the space landed on, including another deck', () => {
    // 36 back 3 = 33 Commons: the chained draw comes from the other deck.
    const s = playing(3);
    s.players[0]!.pos = 33;
    stackDeck(s, 'fortune', 'F10');
    stackDeck(s, 'commons', 'C02');
    const ev = rollWith(s, [1, 2]);
    expect(s.players[0]!.pos).toBe(33);
    expect(ev.filter((e) => e.e === 'card').map((e) => (e as { card: string }).card)).toEqual(['F10', 'C02']);
    expect(s.players[0]!.cash).toBe(1700);
  });

  it('go back three from the first fortune space lands on the levy and taxes', () => {
    const { s } = drawFortune('F10', 4, [1, 2]); // 7 -> 4 Dock Levy
    expect(s.players[0]!.pos).toBe(4);
    expect(s.players[0]!.cash).toBe(1300);
  });

  it('go to jail card jails without salary', () => {
    const { s } = drawFortune('F11', 33, [1, 2]);
    expect(s.players[0]!.inJail).toBe(true);
    expect(s.players[0]!.cash).toBe(1500);
  });

  it('take a trip to the first transit collects salary and charges normal fare', () => {
    const s = playing(3);
    own(s, 1, ['north-ferry']);
    s.players[0]!.pos = 33;
    stackDeck(s, 'fortune', 'F14');
    rollWith(s, [1, 2]);
    expect(s.players[0]!.pos).toBe(5);
    expect(s.players[0]!.cash).toBe(1500 + 200 - 25);
  });
});

describe('payment cards', () => {
  it('receipts and payments move money with the bank', () => {
    expect(drawFortune('F16').s.players[0]!.cash).toBe(1650);
    expect(drawFortune('F13').s.players[0]!.cash).toBe(1485);
  });

  it('pay each player settles each opponent in turn order', () => {
    const { s, ev } = drawFortune('F15');
    expect(s.players.map((p) => p.cash)).toEqual([1400, 1550, 1550]);
    const order = ev.filter((e) => e.e === 'transfer' && e.reason === 'card').map((e) => (e as { to: number }).to);
    expect(order).toEqual([1, 2]);
  });

  it('collect from each player opens a debt for a payer who cannot pay, then continues', () => {
    const s = playing(3);
    setCash(s, 1, 5);
    own(s, 1, ['kelp-row']);
    s.players[0]!.pos = 14;
    stackDeck(s, 'commons', 'C09');
    rollWith(s, [1, 2]); // 17 Commons
    expect(topFrame(s)).toMatchObject({ k: 'debt', debtor: 1, creditor: 0, amount: 10 });
    expect(validate(ctx, s, 1, { t: 'bankrupt' })?.code).toBe('canStillRaise');
    act(s, 1, { t: 'mortgage', space: idx('kelp-row') });
    act(s, 1, { t: 'payDebt' });
    expect(s.players.map((p) => p.cash)).toEqual([1520, 25, 1490]);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('a payer going bankrupt mid-queue gives its assets to the collector and the queue continues', () => {
    const s = playing(3);
    setCash(s, 1, 5);
    s.players[0]!.pos = 14;
    stackDeck(s, 'commons', 'C09');
    rollWith(s, [1, 2]);
    act(s, 1, { t: 'bankrupt' });
    expect(s.players[1]!.bankrupt).toBe(true);
    expect(s.players.map((p) => p.cash)).toEqual([1500 + 5 + 10, 0, 1490]);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('repairs charge per house and per hotel', () => {
    const s = playing(3);
    own(s, 0, ['kelp-row', 'gull-lane', 'ferry-steps', 'netmaker-street', 'pier-walk']);
    s.props[idx('kelp-row')]!.level = 5;
    s.props[idx('gull-lane')]!.level = 4;
    s.props[idx('ferry-steps')]!.level = 2;
    s.props[idx('netmaker-street')]!.level = 2;
    s.props[idx('pier-walk')]!.level = 2;
    s.bank.hotels -= 1;
    s.bank.houses -= 10;
    s.players[0]!.pos = 4;
    stackDeck(s, 'fortune', 'F12');
    rollWith(s, [1, 2]);
    // 10 houses * 25 + 1 hotel * 100
    expect(s.players[0]!.cash).toBe(1500 - 350);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });
});
