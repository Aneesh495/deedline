// G05: building rules, finite stock, even building and selling, hotel
// exchange, shortage claims and auctions, and debt with buildings.
import { describe, expect, it } from 'vitest';
import { checkInvariants, liquidationValue, validate } from '../src/index.ts';
import type { GameState } from '../src/index.ts';
import { act, ctx, idx, own, playing, setCash, topFrame } from './helpers.ts';

const FOUNDRY = ['anvil-street', 'bellows-lane', 'forge-square'];
const SUMMIT = ['lookout-heights', 'crown-promenade'];
const GARDEN = ['fern-avenue', 'willow-crescent', 'glasshouse-park'];

function levels(s: GameState, keys: string[]) {
  return keys.map((k) => s.props[idx(k)]!.level);
}

function setLevels(s: GameState, keys: string[], lv: number[]) {
  keys.forEach((k, i) => {
    const l = lv[i]!;
    const pr = s.props[idx(k)]!;
    const delta = l - pr.level;
    if (pr.level === 5) s.bank.hotels += 1;
    else s.bank.houses += pr.level;
    pr.level = l;
    if (l === 5) s.bank.hotels -= 1;
    else s.bank.houses -= l;
    void delta;
  });
}

describe('building', () => {
  it('requires the whole set and no mortgage in it', () => {
    const s = playing(2);
    own(s, 0, FOUNDRY.slice(0, 2));
    expect(validate(ctx, s, 0, { t: 'build', space: idx('anvil-street') })?.code).toBe('incompleteSet');
    own(s, 0, [FOUNDRY[2]!]);
    s.props[idx('forge-square')]!.mortgaged = true;
    expect(validate(ctx, s, 0, { t: 'build', space: idx('anvil-street') })?.code).toBe('setHasMortgage');
  });

  it('builds evenly and works outside the owner turn', () => {
    const s = playing(2);
    own(s, 1, FOUNDRY);
    act(s, 1, { t: 'build', space: idx('anvil-street') });
    expect(validate(ctx, s, 1, { t: 'build', space: idx('anvil-street') })?.code).toBe('unevenBuild');
    act(s, 1, { t: 'build', space: idx('bellows-lane') });
    act(s, 1, { t: 'build', space: idx('forge-square') });
    act(s, 1, { t: 'build', space: idx('anvil-street') });
    expect(levels(s, FOUNDRY)).toEqual([2, 1, 1]);
    expect(s.players[1]!.cash).toBe(1500 - 4 * 150);
    expect(s.bank.houses).toBe(28);
  });

  it('a hotel needs four houses on every street, costs one house price and returns four houses', () => {
    const s = playing(2);
    own(s, 0, SUMMIT);
    setLevels(s, SUMMIT, [4, 3]);
    expect(validate(ctx, s, 0, { t: 'build', space: idx('lookout-heights') })?.code).toBe('unevenBuild');
    act(s, 0, { t: 'build', space: idx('crown-promenade') });
    const houses = s.bank.houses;
    act(s, 0, { t: 'build', space: idx('lookout-heights') });
    expect(levels(s, SUMMIT)).toEqual([5, 4]);
    expect(s.bank.houses).toBe(houses + 4);
    expect(s.bank.hotels).toBe(11);
    expect(validate(ctx, s, 0, { t: 'build', space: idx('lookout-heights') })?.code).toBe('maxLevel');
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('cannot build a house when the bank has none left', () => {
    const s = playing(2);
    own(s, 0, SUMMIT);
    const mud = ['kelp-row', 'gull-lane'];
    const tide = ['ferry-steps', 'netmaker-street', 'pier-walk'];
    const lantern = ['lamplight-way', 'chandler-court', 'rope-street'];
    own(s, 1, [...mud, ...tide, ...lantern]);
    setLevels(s, mud, [4, 4]);
    setLevels(s, tide, [4, 4, 4]);
    setLevels(s, lantern, [4, 4, 4]);
    expect(s.bank.houses).toBe(0);
    expect(checkInvariants(ctx, s)).toEqual([]);
    expect(validate(ctx, s, 0, { t: 'build', space: idx('lookout-heights') })?.code).toBe('houseStockEmpty');
  });

  it('cannot build a hotel when the bank has none left', () => {
    const s = playing(2);
    own(s, 0, SUMMIT);
    setLevels(s, SUMMIT, [4, 4]);
    const sets = [
      ['kelp-row', 'gull-lane'],
      ['ferry-steps', 'netmaker-street', 'pier-walk'],
      ['lamplight-way', 'chandler-court', 'rope-street'],
      ['spice-yard', 'weavers-row', 'grain-exchange'],
    ];
    for (const g of sets) {
      own(s, 1, g);
      setLevels(s, g, g.map(() => 5));
    }
    own(s, 1, FOUNDRY);
    setLevels(s, FOUNDRY, [5, 4, 4]);
    expect(s.bank.hotels).toBe(0);
    expect(checkInvariants(ctx, s)).toEqual([]);
    expect(validate(ctx, s, 0, { t: 'build', space: idx('lookout-heights') })?.code).toBe('hotelStockEmpty');
  });

  it('sells evenly for half price; a hotel sale needs four houses from the bank', () => {
    const s = playing(2);
    own(s, 0, FOUNDRY);
    setLevels(s, FOUNDRY, [5, 5, 4]);
    expect(validate(ctx, s, 0, { t: 'sell', space: idx('forge-square') })?.code).toBe('unevenSell');
    act(s, 0, { t: 'sell', space: idx('anvil-street') });
    expect(levels(s, FOUNDRY)).toEqual([4, 5, 4]);
    expect(s.players[0]!.cash).toBe(1575);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('with limited houses, a hotel cannot be exchanged one level and the group sale picks a stock-feasible target', () => {
    const s = playing(3);
    own(s, 0, FOUNDRY);
    setLevels(s, FOUNDRY, [5, 5, 5]);
    // 3 hotels on board, 32 houses in bank; now take 29 houses out on seat 1's sets.
    own(s, 1, GARDEN);
    own(s, 1, SUMMIT);
    own(s, 1, ['spice-yard', 'weavers-row', 'grain-exchange']);
    setLevels(s, GARDEN, [4, 4, 4]);
    setLevels(s, SUMMIT, [4, 4]);
    setLevels(s, ['spice-yard', 'weavers-row', 'grain-exchange'], [3, 3, 3]);
    expect(s.bank.houses).toBe(32 - 12 - 8 - 9);
    expect(s.bank.houses).toBe(3);
    expect(validate(ctx, s, 0, { t: 'sell', space: idx('anvil-street') })?.code).toBe('hotelBreakNeedsHouses');
    // To 1 house each needs 3 houses: allowed. To 2 each needs 6: refused.
    expect(validate(ctx, s, 0, { t: 'sellGroup', group: 'foundry', levels: [2, 2, 2] })?.code).toBe('hotelBreakNeedsHouses');
    expect(validate(ctx, s, 0, { t: 'sellGroup', group: 'foundry', levels: [2, 1, 1] })?.code).toBe('hotelBreakNeedsHouses');
    act(s, 0, { t: 'sellGroup', group: 'foundry', levels: [1, 1, 1] });
    expect(levels(s, FOUNDRY)).toEqual([1, 1, 1]);
    expect(s.bank.houses).toBe(0);
    expect(s.bank.hotels).toBe(12);
    // 12 levels removed at 75 each.
    expect(s.players[0]!.cash).toBe(1500 + 12 * 75);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('liquidation value counts buildings at half cost and unmortgaged deeds at their mortgage value', () => {
    const s = playing(2);
    own(s, 0, SUMMIT);
    setLevels(s, SUMMIT, [5, 4]);
    s.props[idx('kelp-row')]!.owner = 0;
    s.props[idx('kelp-row')]!.mortgaged = true;
    expect(liquidationValue(ctx, s, 0)).toBe(1500 + 9 * 100 + 175 + 200);
  });
});

describe('building shortage', () => {
  function shortageGame() {
    const s = playing(3);
    own(s, 0, FOUNDRY);
    own(s, 1, GARDEN);
    own(s, 2, SUMMIT);
    // Put 30 houses on seat 2's and seat 1's sets so 2 remain in the bank.
    own(s, 2, ['spice-yard', 'weavers-row', 'grain-exchange', 'lamplight-way', 'chandler-court', 'rope-street']);
    setLevels(s, ['spice-yard', 'weavers-row', 'grain-exchange'], [4, 4, 4]);
    setLevels(s, ['lamplight-way', 'chandler-court', 'rope-street'], [4, 4, 4]);
    setLevels(s, SUMMIT, [3, 3]);
    expect(s.bank.houses).toBe(32 - 24 - 6);
    return s;
  }

  it('opens a sealed claim round when demand for the last houses exceeds stock', () => {
    const s = shortageGame();
    act(s, 0, { t: 'build', space: idx('anvil-street') });
    const f = topFrame(s);
    expect(f?.k).toBe('shortage');
    expect((f as { eligible: number[] }).eligible).toEqual([0, 1, 2]);
    expect(validate(ctx, s, 0, { t: 'declare', count: 0 })?.code).toBe('declareRange');
  });

  it('auctions each unit when declared demand exceeds stock; bids start at 10 and payment goes to the bank', () => {
    const s = shortageGame();
    act(s, 0, { t: 'build', space: idx('anvil-street') });
    act(s, 0, { t: 'declare', count: 3 });
    act(s, 1, { t: 'declare', count: 2 });
    act(s, 2, { t: 'declare', count: 0 });
    let f = topFrame(s);
    expect(f).toMatchObject({ k: 'auction', reason: 'shortage', item: { kind: 'building', type: 'house' } });
    expect((f as { bidders: number[] }).bidders.sort()).toEqual([0, 1]);
    act(s, 1, { t: 'bid', amount: 10 });
    act(s, 0, { t: 'bid', amount: 120 });
    act(s, 1, { t: 'pass' });
    expect(topFrame(s)).toMatchObject({ k: 'place', seat: 0, type: 'house', price: 120 });
    act(s, 0, { t: 'place', space: idx('bellows-lane') });
    f = topFrame(s);
    expect(f).toMatchObject({ k: 'auction', reason: 'shortage' });
    act(s, 0, { t: 'pass' });
    act(s, 1, { t: 'bid', amount: 11 });
    act(s, 0, { t: 'pass' });
    act(s, 1, { t: 'place', space: idx('fern-avenue') });
    expect(s.bank.houses).toBe(0);
    expect(topFrame(s)?.k).toBe('turn');
    expect(s.players[0]!.cash).toBe(1500 - 120);
    expect(s.players[1]!.cash).toBe(1500 - 11);
    expect(checkInvariants(ctx, s)).toEqual([]);
  });

  it('builds normally at list price when declared demand fits the stock', () => {
    const s = shortageGame();
    act(s, 0, { t: 'build', space: idx('anvil-street') });
    act(s, 0, { t: 'declare', count: 1 });
    act(s, 1, { t: 'declare', count: 1 });
    act(s, 2, { t: 'declare', count: 0 });
    expect(levels(s, FOUNDRY)).toEqual([1, 0, 0]);
    expect(s.players[0]!.cash).toBe(1350);
    // Seat 1 declared this turn and is not asked again; it builds directly.
    act(s, 1, { t: 'build', space: idx('fern-avenue') });
    expect(s.bank.houses).toBe(0);
  });
});
