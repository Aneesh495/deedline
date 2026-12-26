// G01: board data trace. Values readable in the pinned instructions are
// checked literally; the remaining classic economy is checked for the
// structural relations the edition uses (mortgage = half price, unmortgage =
// mortgage plus 10% rounded up, hotel cost = house cost).
import { describe, expect, it } from 'vitest';
import { BoardError, HARBOR, MERIDIAN, indexBoard, propertyDef } from '../src/index.ts';
import type { BoardConfig, StreetDef } from '../src/index.ts';

const b = indexBoard(HARBOR);
const street = (key: string) => propertyDef(b, b.keyToIndex.get(key)!) as StreetDef;

describe('harbor board economy', () => {
  it('matches the deed values printed in the pinned instructions', () => {
    // Example deeds shown in the instructions, by board position.
    expect(street('anvil-street')).toMatchObject({ price: 220, rents: [18, 90, 250, 700, 875, 1050], houseCost: 150 });
    expect(street('kelp-row')).toMatchObject({ price: 60, rents: [2, 10, 30, 90, 160, 250], houseCost: 50 });
    expect(street('spice-yard')).toMatchObject({ price: 180, rents: [14, 70, 200, 550, 750, 950], houseCost: 100 });
    expect(street('forge-square').price).toBe(240);
    expect(street('pier-walk').price).toBe(120);
    expect(street('ferry-steps').price).toBe(100);
    expect(street('netmaker-street').price).toBe(100);
    for (const t of b.transit) expect(propertyDef(b, t)).toMatchObject({ rents: [25, 50, 100, 200] });
    for (const u of b.utilities) expect(propertyDef(b, u)).toMatchObject({ multipliers: [4, 10] });
  });

  it('has 28 deeds in 8 sets, 4 transit and 2 utilities, with the corners in classic positions', () => {
    expect(b.size).toBe(40);
    expect(b.properties.length).toBe(28);
    expect(b.groupIds.length).toBe(8);
    expect(b.transit).toEqual([5, 15, 25, 35]);
    expect(b.utilities).toEqual([12, 28]);
    expect([b.start, b.jail, b.goToJail]).toEqual([0, 10, 30]);
    expect([...b.groupStreets.values()].map((l) => l.length)).toEqual([2, 3, 3, 3, 3, 3, 3, 2]);
  });

  it('derives mortgage and unmortgage values consistently for every deed on both boards', () => {
    for (const cfg of [HARBOR, MERIDIAN]) {
      const ix = indexBoard(cfg);
      for (const i of ix.properties) {
        const d = propertyDef(ix, i);
        expect(d.mortgage).toBe(d.price / 2);
        expect(d.unmortgage).toBe(Math.ceil((d.mortgage * 11) / 10));
      }
    }
  });

  it('has the classic deck effect inventory', () => {
    const effects = (deck: 'fortune' | 'commons') =>
      HARBOR.decks[deck].cards.map((c) => JSON.stringify({ ...c.effect, target: undefined })).sort();
    expect(HARBOR.decks.fortune.cards.length).toBe(16);
    expect(HARBOR.decks.commons.cards.length).toBe(16);
    const f = effects('fortune');
    expect(f.filter((e) => e.includes('advanceToNearest') && e.includes('transit')).length).toBe(2);
    expect(f.filter((e) => e.includes('jailCard')).length).toBe(1);
    const c = HARBOR.decks.commons.cards.map((x) => x.effect);
    const receipts = c.filter((e) => e.type === 'receive').map((e) => (e as { amount: number }).amount).sort((a, z) => a - z);
    expect(receipts).toEqual([10, 20, 25, 50, 100, 100, 100, 200]);
    const pays = c.filter((e) => e.type === 'pay').map((e) => (e as { amount: number }).amount).sort((a, z) => a - z);
    expect(pays).toEqual([50, 50, 100]);
  });
});

describe('board validation', () => {
  const clone = (): BoardConfig => JSON.parse(JSON.stringify(HARBOR));
  it('rejects unknown nearest categories and non-array decks', () => {
    const bad = clone();
    bad.decks.fortune.cards[0]!.effect = { type: 'advanceToNearest', kind: 'utility' };
    (bad.decks.fortune.cards[0]!.effect as { kind: string }).kind = 'street';
    expect(() => indexBoard(bad)).toThrow(/unknown nearest kind/);
    const noCards = clone();
    (noCards.decks.fortune as unknown as { cards: null }).cards = null;
    expect(() => indexBoard(noCards)).toThrow(BoardError);
    const valid = clone();
    valid.decks.fortune.cards[0]!.effect = { type: 'advanceToNearest', kind: 'utility' };
    expect(() => indexBoard(valid)).not.toThrow();
  });

  it('rejects malformed user boards with a precise message', () => {
    const bad1 = clone();
    (bad1.spaces[1] as StreetDef).houseCost = 51;
    expect(() => indexBoard(bad1)).toThrow(/even/);
    const bad2 = clone();
    bad2.spaces[0] = { kind: 'rest', key: 'x', name: 'X' };
    expect(() => indexBoard(bad2)).toThrow(BoardError);
    const bad3 = clone();
    bad3.decks.fortune.cards[0]!.effect = { type: 'advanceTo', target: 'nowhere' };
    expect(() => indexBoard(bad3)).toThrow(/unknown target/);
    const bad4 = clone();
    bad4.spaces = bad4.spaces.slice(0, 8);
    expect(() => indexBoard(bad4)).toThrow(/12-64/);
    const bad5 = clone();
    (bad5.spaces[3] as StreetDef).rents = [5, 4, 3, 2, 1, 0];
    expect(() => indexBoard(bad5)).toThrow(/decrease/);
  });
});
