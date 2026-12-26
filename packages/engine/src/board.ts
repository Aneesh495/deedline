// Board configuration: the static map a game is played on.
//
// A board lists every space in clockwise order starting at the salary space,
// the color groups, and the two card decks. Card targets refer to space keys
// rather than indices so a deck definition stays readable. validateBoard
// checks every structural rule the engine relies on, so user-supplied boards
// fail early with a precise message instead of misbehaving mid-game.

import type { CardId, DeckId, Money, SpaceIdx } from './types.ts';
import { hashValue } from './hash.ts';

export interface StreetDef {
  kind: 'street';
  key: string;
  name: string;
  group: string;
  price: Money;
  /** Rent at level 0..5: unimproved, 1-4 houses, hotel. */
  rents: [Money, Money, Money, Money, Money, Money];
  houseCost: Money;
  mortgage: Money;
  unmortgage: Money;
}

export interface TransitDef {
  kind: 'transit';
  key: string;
  name: string;
  price: Money;
  /** Rent indexed by number of transit spaces the owner holds, minus one. */
  rents: Money[];
  mortgage: Money;
  unmortgage: Money;
}

export interface UtilityDef {
  kind: 'utility';
  key: string;
  name: string;
  price: Money;
  /** Dice multiplier indexed by number of utilities owned, minus one. */
  multipliers: number[];
  mortgage: Money;
  unmortgage: Money;
}

export interface TaxDef {
  kind: 'tax';
  key: string;
  name: string;
  amount: Money;
}

export interface DeckSpaceDef {
  kind: 'deck';
  key: string;
  name: string;
  deck: DeckId;
}

export interface CornerDef {
  kind: 'start' | 'jail' | 'goToJail' | 'rest';
  key: string;
  name: string;
}

export type SpaceDef = StreetDef | TransitDef | UtilityDef | TaxDef | DeckSpaceDef | CornerDef;
export type PropertyDef = StreetDef | TransitDef | UtilityDef;

export interface GroupDef {
  id: string;
  name: string;
  /** CSS color for the group band. */
  color: string;
}

export type CardEffect =
  | { type: 'advanceTo'; target: string }
  | { type: 'advanceToNearest'; kind: 'transit' | 'utility' }
  | { type: 'moveBack'; steps: number }
  | { type: 'goToJail' }
  | { type: 'receive'; amount: Money }
  | { type: 'pay'; amount: Money }
  | { type: 'payEachPlayer'; amount: Money }
  | { type: 'collectFromEachPlayer'; amount: Money }
  | { type: 'repairs'; perHouse: Money; perHotel: Money }
  | { type: 'jailCard' };

export interface CardDef {
  id: CardId;
  text: string;
  effect: CardEffect;
}

export interface DeckDef {
  id: DeckId;
  name: string;
  cards: CardDef[];
}

export interface BoardConfig {
  schema: 'deedline.board/1';
  id: string;
  version: string;
  name: string;
  /** True when the economy matches the pinned classic edition exactly. */
  classicEconomy: boolean;
  currency: { symbol: string; name: string };
  spaces: SpaceDef[];
  groups: GroupDef[];
  decks: Record<DeckId, DeckDef>;
}

/** Precomputed lookups derived from a validated board. */
export interface BoardIndex {
  config: BoardConfig;
  hash: string;
  size: number;
  start: SpaceIdx;
  jail: SpaceIdx;
  goToJail: SpaceIdx;
  properties: SpaceIdx[];
  streets: SpaceIdx[];
  transit: SpaceIdx[];
  utilities: SpaceIdx[];
  groupOf: (string | null)[];
  groupStreets: Map<string, SpaceIdx[]>;
  groupIds: string[];
  keyToIndex: Map<string, SpaceIdx>;
  cards: Map<CardId, { deck: DeckId; def: CardDef }>;
  deckIds: DeckId[];
}

export function isProperty(s: SpaceDef): s is PropertyDef {
  return s.kind === 'street' || s.kind === 'transit' || s.kind === 'utility';
}

export class BoardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BoardError';
  }
}

function req(cond: boolean, msg: string): void {
  if (!cond) throw new BoardError(msg);
}

const isMoney = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/**
 * Validate a board and build its index. Throws BoardError naming the first
 * problem found. Limits (sizes, counts) keep user boards within the bounds
 * the engine, UI and analysis code are written for.
 */
export function indexBoard(config: BoardConfig): BoardIndex {
  req(config.schema === 'deedline.board/1', `unsupported board schema ${String(config.schema)}`);
  req(typeof config.id === 'string' && /^[a-z0-9-]{1,40}$/.test(config.id), 'board id must be 1-40 chars of a-z, 0-9, -');
  req(Array.isArray(config.spaces), 'spaces must be an array');
  const size = config.spaces.length;
  req(size >= 12 && size <= 64, `board must have 12-64 spaces, has ${size}`);
  req(Array.isArray(config.groups) && config.groups.length >= 1 && config.groups.length <= 16, 'board needs 1-16 groups');

  const keyToIndex = new Map<string, SpaceIdx>();
  const groupIds = config.groups.map((g) => g.id);
  req(new Set(groupIds).size === groupIds.length, 'duplicate group id');
  const groupStreets = new Map<string, SpaceIdx[]>();
  for (const g of groupIds) groupStreets.set(g, []);

  let start = -1;
  let jail = -1;
  let goToJail = -1;
  const properties: SpaceIdx[] = [];
  const streets: SpaceIdx[] = [];
  const transit: SpaceIdx[] = [];
  const utilities: SpaceIdx[] = [];
  const groupOf: (string | null)[] = [];

  config.spaces.forEach((s, i) => {
    req(typeof s.key === 'string' && s.key.length > 0 && s.key.length <= 48, `space ${i}: bad key`);
    req(!keyToIndex.has(s.key), `duplicate space key ${s.key}`);
    keyToIndex.set(s.key, i);
    req(typeof s.name === 'string' && s.name.length > 0 && s.name.length <= 40, `space ${s.key}: name must be 1-40 chars`);
    groupOf.push(null);
    switch (s.kind) {
      case 'start':
        req(start === -1, 'more than one start space');
        start = i;
        break;
      case 'jail':
        req(jail === -1, 'more than one jail space');
        jail = i;
        break;
      case 'goToJail':
        req(goToJail === -1, 'more than one go-to-jail space');
        goToJail = i;
        break;
      case 'rest':
        break;
      case 'tax':
        req(isMoney(s.amount) && s.amount > 0, `tax ${s.key}: amount must be a positive integer`);
        break;
      case 'deck':
        req(s.deck === 'fortune' || s.deck === 'commons', `deck space ${s.key}: unknown deck`);
        break;
      case 'street': {
        req(groupStreets.has(s.group), `street ${s.key}: unknown group ${s.group}`);
        req(isMoney(s.price) && s.price > 0, `street ${s.key}: bad price`);
        req(Array.isArray(s.rents) && s.rents.length === 6 && s.rents.every(isMoney), `street ${s.key}: rents must be 6 integers`);
        for (let l = 1; l < 6; l++) {
          req((s.rents[l] as number) >= (s.rents[l - 1] as number), `street ${s.key}: rents must not decrease with level`);
        }
        req(isMoney(s.houseCost) && s.houseCost > 0 && s.houseCost % 2 === 0, `street ${s.key}: house cost must be a positive even integer`);
        checkMortgage(s.key, s.price, s.mortgage, s.unmortgage);
        groupStreets.get(s.group)!.push(i);
        groupOf[i] = s.group;
        properties.push(i);
        streets.push(i);
        break;
      }
      case 'transit':
        req(isMoney(s.price) && s.price > 0, `transit ${s.key}: bad price`);
        req(Array.isArray(s.rents) && s.rents.length >= 1 && s.rents.every(isMoney), `transit ${s.key}: bad rents`);
        checkMortgage(s.key, s.price, s.mortgage, s.unmortgage);
        properties.push(i);
        transit.push(i);
        break;
      case 'utility':
        req(isMoney(s.price) && s.price > 0, `utility ${s.key}: bad price`);
        req(Array.isArray(s.multipliers) && s.multipliers.length >= 1 && s.multipliers.every((m) => isMoney(m) && m > 0), `utility ${s.key}: bad multipliers`);
        checkMortgage(s.key, s.price, s.mortgage, s.unmortgage);
        properties.push(i);
        utilities.push(i);
        break;
      default:
        throw new BoardError(`space ${i}: unknown kind ${(s as { kind: string }).kind}`);
    }
  });

  req(start === 0, 'the start space must be index 0');
  req(jail >= 0, 'board needs a jail space');
  req(goToJail >= 0, 'board needs a go-to-jail space');
  for (const [g, list] of groupStreets) {
    req(list.length >= 1 && list.length <= 4, `group ${g} must contain 1-4 streets`);
  }
  for (const t of transit) {
    const def = config.spaces[t] as TransitDef;
    req(def.rents.length >= transit.length, `transit ${def.key}: needs a rent for each possible count (${transit.length})`);
  }
  for (const u of utilities) {
    const def = config.spaces[u] as UtilityDef;
    req(def.multipliers.length >= utilities.length, `utility ${def.key}: needs a multiplier for each possible count`);
  }

  const cards = new Map<CardId, { deck: DeckId; def: CardDef }>();
  const deckIds: DeckId[] = ['fortune', 'commons'];
  for (const d of deckIds) {
    const deck = config.decks?.[d];
    req(!!deck && deck.id === d, `missing deck ${d}`);
    req(Array.isArray(deck.cards) && deck.cards.length >= 1 && deck.cards.length <= 40, `deck ${d} must have 1-40 cards`);
    for (const c of deck.cards) {
      req(typeof c.id === 'string' && /^[A-Za-z0-9_-]{1,16}$/.test(c.id), `deck ${d}: bad card id`);
      req(!cards.has(c.id), `duplicate card id ${c.id}`);
      req(typeof c.text === 'string' && c.text.length > 0 && c.text.length <= 240, `card ${c.id}: text must be 1-240 chars`);
      checkEffect(c, keyToIndex, transit.length, utilities.length);
      cards.set(c.id, { deck: d, def: c });
    }
  }
  for (const s of config.spaces) {
    if (s.kind === 'deck') req(config.decks[s.deck].cards.length > 0, `deck ${s.deck} is empty`);
  }

  return {
    config,
    hash: hashValue(config),
    size,
    start,
    jail,
    goToJail,
    properties,
    streets,
    transit,
    utilities,
    groupOf,
    groupStreets,
    groupIds,
    keyToIndex,
    cards,
    deckIds,
  };
}

function checkMortgage(key: string, price: Money, mortgage: Money, unmortgage: Money): void {
  req(isMoney(mortgage) && mortgage > 0 && mortgage <= price, `${key}: mortgage must be in (0, price]`);
  req(isMoney(unmortgage) && unmortgage >= mortgage, `${key}: unmortgage cost must be at least the mortgage value`);
}

function checkEffect(c: CardDef, keys: Map<string, number>, nTransit: number, nUtil: number): void {
  const e = c.effect;
  switch (e.type) {
    case 'advanceTo':
      req(keys.has(e.target), `card ${c.id}: unknown target ${e.target}`);
      break;
    case 'advanceToNearest':
      req(e.kind === 'transit' || e.kind === 'utility', `card ${c.id}: unknown nearest kind ${String(e.kind)}`);
      req(e.kind === 'transit' ? nTransit > 0 : nUtil > 0, `card ${c.id}: board has no ${e.kind}`);
      break;
    case 'moveBack':
      req(Number.isInteger(e.steps) && e.steps >= 1 && e.steps <= 12, `card ${c.id}: moveBack steps must be 1-12`);
      break;
    case 'receive':
    case 'pay':
    case 'payEachPlayer':
    case 'collectFromEachPlayer':
      req(isMoney(e.amount) && e.amount > 0, `card ${c.id}: amount must be a positive integer`);
      break;
    case 'repairs':
      req(isMoney(e.perHouse) && isMoney(e.perHotel), `card ${c.id}: repair costs must be integers`);
      break;
    case 'goToJail':
    case 'jailCard':
      break;
    default:
      throw new BoardError(`card ${c.id}: unknown effect ${(e as { type: string }).type}`);
  }
}

export function spaceDef(b: BoardIndex, i: SpaceIdx): SpaceDef {
  const s = b.config.spaces[i];
  if (!s) throw new RangeError(`space index ${i} out of range`);
  return s;
}

export function propertyDef(b: BoardIndex, i: SpaceIdx): PropertyDef {
  const s = spaceDef(b, i);
  if (!isProperty(s)) throw new RangeError(`space ${i} is not a property`);
  return s;
}

export function streetDef(b: BoardIndex, i: SpaceIdx): StreetDef {
  const s = spaceDef(b, i);
  if (s.kind !== 'street') throw new RangeError(`space ${i} is not a street`);
  return s;
}

/** Forward distance from `from` to `to`, in [0, size). */
export function forwardDistance(b: BoardIndex, from: SpaceIdx, to: SpaceIdx): number {
  return (to - from + b.size) % b.size;
}

/** The first space of the given kind strictly ahead of `from`, wrapping. */
export function nearestAhead(b: BoardIndex, from: SpaceIdx, kind: 'transit' | 'utility'): SpaceIdx {
  const list = kind === 'transit' ? b.transit : b.utilities;
  let best = -1;
  let bestD = Infinity;
  for (const i of list) {
    const d = forwardDistance(b, from, i) || b.size;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  if (best < 0) throw new RangeError(`board has no ${kind}`);
  return best;
}

export function allCardIds(b: BoardIndex, deck: DeckId): CardId[] {
  return b.config.decks[deck].cards.map((c) => c.id);
}
