// Game construction, cloning and small read-only helpers over GameState.

import type { BoardConfig, BoardIndex } from './board.ts';
import { allCardIds, indexBoard } from './board.ts';
import type { RuleProfile } from './rules.ts';
import { seedFromString, shuffleInPlace } from './rng.ts';
import type { DeckId, Frame, GameOptions, GameState, PlayerState, PropState, Seat, SpaceIdx, TradeOffer } from './types.ts';
import { BANK } from './types.ts';

export const ENGINE_VERSION = '1.0.0';

/** Immutable configuration shared by every state of one game. */
export interface EngineContext {
  b: BoardIndex;
  r: RuleProfile;
}

const contextCache = new WeakMap<BoardConfig, Map<string, EngineContext>>();

export function makeContext(board: BoardConfig, rules: RuleProfile): EngineContext {
  let byRules = contextCache.get(board);
  if (!byRules) {
    byRules = new Map();
    contextCache.set(board, byRules);
  }
  const key = `${rules.id}@${rules.version}`;
  let ctx = byRules.get(key);
  if (!ctx) {
    ctx = { b: indexBoard(board), r: rules };
    byRules.set(key, ctx);
  }
  return ctx;
}

export const DEFAULT_OPTIONS: GameOptions = Object.freeze({
  turnCap: null,
  managementCap: 200,
  proposalCap: 6,
  offerTtlTurns: 2,
  maxOpenOffers: 8,
}) as GameOptions;

export interface SeatSetup {
  name: string;
}

export interface GameSetup {
  seats: SeatSetup[];
  /** Private seed. The journal stores only its commitment until the game ends. */
  seed: string;
  options?: Partial<GameOptions>;
}

export function newGame(ctx: EngineContext, setup: GameSetup): GameState {
  const { b, r } = ctx;
  const n = setup.seats.length;
  if (n < r.players.min || n > r.players.max) {
    throw new RangeError(`${r.label} supports ${r.players.min}-${r.players.max} players, got ${n}`);
  }
  const options: GameOptions = { ...DEFAULT_OPTIONS, ...(setup.options ?? {}) };
  const rng = seedFromString(setup.seed);
  const players: PlayerState[] = setup.seats.map((s, seat) => ({
    seat,
    name: s.name.slice(0, 24) || `Player ${seat + 1}`,
    cash: r.startingCash,
    pos: b.start,
    inJail: false,
    jailAttempts: 0,
    bankrupt: false,
    cards: [],
    mgmt: 0,
    proposals: 0,
  }));
  const props: (PropState | null)[] = b.config.spaces.map((s) =>
    s.kind === 'street' || s.kind === 'transit' || s.kind === 'utility' ? { owner: BANK, mortgaged: false, level: 0 } : null,
  );
  // Setup steps 3 and 4: shuffle both decks face down. Fortune is shuffled
  // first so a seed always produces the same pair of orders.
  const decks = {} as GameState['decks'];
  for (const d of ['fortune', 'commons'] as DeckId[]) {
    const queue = shuffleInPlace(rng, allCardIds(b, d));
    decks[d] = { queue, unseen: queue.length };
  }
  const allSeats = players.map((p) => p.seat);
  const state: GameState = {
    schema: 'deedline.state/1',
    engineVersion: ENGINE_VERSION,
    rulesId: r.id,
    rulesVersion: r.version,
    boardId: b.config.id,
    boardVersion: b.config.version,
    options,
    rng,
    seq: 0,
    turn: 0,
    status: 'order',
    players,
    order: [],
    active: -1,
    doubles: 0,
    lastDice: null,
    props,
    bank: { houses: r.stock.houses, hotels: r.stock.hotels, paidOut: 0, received: 0 },
    decks,
    stack: [{ k: 'orderRoll', round: 1, contenders: allSeats, rolls: allSeats.map(() => null) }],
    offers: [],
    nextOfferId: 1,
    waivers: { house: [], hotel: [] },
    winner: null,
    eliminated: [],
  };
  return state;
}

function cloneFrame(f: Frame): Frame {
  switch (f.k) {
    case 'orderRoll':
      return { ...f, contenders: f.contenders.slice(), rolls: f.rolls.slice() };
    case 'auction':
      return { ...f, item: { ...f.item }, bidders: f.bidders.slice(), passed: f.passed.slice() };
    case 'shortage':
      return { ...f, eligible: f.eligible.slice(), declared: f.declared.slice() };
    case 'transferFee':
      return { ...f, spaces: f.spaces.slice() };
    case 'opPay':
      return { ...f, queue: f.queue.map((e) => ({ ...e })) };
    case 'opAuctionQueue':
      return { ...f, spaces: f.spaces.slice() };
    case 'opShortageSale':
      return { ...f, demand: f.demand.slice() };
    default:
      return { ...f };
  }
}

function cloneOffer(o: TradeOffer): TradeOffer {
  return {
    ...o,
    give: { cash: o.give.cash, spaces: o.give.spaces.slice(), cards: o.give.cards.slice() },
    take: { cash: o.take.cash, spaces: o.take.spaces.slice(), cards: o.take.cards.slice() },
  };
}

/** Deep copy without JSON round-tripping; used heavily by search. */
export function cloneState(s: GameState): GameState {
  return {
    ...s,
    options: s.options,
    rng: [s.rng[0], s.rng[1], s.rng[2], s.rng[3]],
    players: s.players.map((p) => ({ ...p, cards: p.cards.slice() })),
    order: s.order.slice(),
    lastDice: s.lastDice ? [s.lastDice[0], s.lastDice[1]] : null,
    props: s.props.map((p) => (p ? { owner: p.owner, mortgaged: p.mortgaged, level: p.level } : null)),
    bank: { ...s.bank },
    decks: {
      fortune: { queue: s.decks.fortune.queue.slice(), unseen: s.decks.fortune.unseen },
      commons: { queue: s.decks.commons.queue.slice(), unseen: s.decks.commons.unseen },
    },
    stack: s.stack.map(cloneFrame),
    offers: s.offers.map(cloneOffer),
    waivers: { house: s.waivers.house.slice(), hotel: s.waivers.hotel.slice() },
    eliminated: s.eliminated.slice(),
  };
}

export function top(s: GameState): Frame | undefined {
  return s.stack[s.stack.length - 1];
}

export function player(s: GameState, seat: Seat): PlayerState {
  const p = s.players[seat];
  if (!p) throw new RangeError(`no seat ${seat}`);
  return p;
}

export function prop(s: GameState, i: SpaceIdx): PropState {
  const p = s.props[i];
  if (!p) throw new RangeError(`space ${i} is not a property`);
  return p;
}

export function livingSeats(s: GameState): Seat[] {
  return s.players.filter((p) => !p.bankrupt).map((p) => p.seat);
}

/** Living seats in turn order starting after `seat` (exclusive). */
export function seatsAfter(s: GameState, seat: Seat): Seat[] {
  const order = s.order.length ? s.order : s.players.map((p) => p.seat);
  const i = order.indexOf(seat);
  const out: Seat[] = [];
  for (let k = 1; k <= order.length; k++) {
    const q = order[(i + k) % order.length] as Seat;
    if (q !== seat && !s.players[q]!.bankrupt) out.push(q);
  }
  return out;
}

export function ownedBy(s: GameState, ctx: EngineContext, seat: Seat): SpaceIdx[] {
  return ctx.b.properties.filter((i) => s.props[i]!.owner === seat);
}

export function ownsFullGroup(s: GameState, ctx: EngineContext, seat: Seat, group: string): boolean {
  const list = ctx.b.groupStreets.get(group);
  if (!list || list.length === 0) return false;
  for (const i of list) if (s.props[i]!.owner !== seat) return false;
  return true;
}

export function isOver(s: GameState): boolean {
  return s.status === 'finished' || s.status === 'capped';
}
