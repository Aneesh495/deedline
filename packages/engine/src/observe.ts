// Seat-specific projection of the canonical state.
//
// The projection is the only view a client or a bot ever receives. It keeps
// everything a person at the table could see or deduce: cash (counted in
// front of each player), deeds and buildings, positions, jail cards held,
// and the cards visibly returned to the bottom of each deck. It removes the
// random generator state, the order of never-revealed cards, other players'
// private offers and the counts in a sealed building-shortage claim.

import type { CardId, DeckId, Frame, GameOptions, GameState, GameStatus, PropState, Seat, TradeOffer } from './types.ts';

export const SPECTATOR = -1;

export interface PublicPlayer {
  seat: Seat;
  name: string;
  cash: number;
  pos: number;
  inJail: boolean;
  jailAttempts: number;
  bankrupt: boolean;
  cards: CardId[];
  /** Management commands used this turn (public: everyone sees them happen). */
  mgmt: number;
  proposals: number;
}

export interface PublicDeck {
  size: number;
  /** Cards at the top whose order nobody has seen. */
  unseen: number;
  /** Cards below the unseen block, top to bottom; public because they were returned openly. */
  knownTail: CardId[];
}

/** Shortage claims are sealed: the projection shows who has answered, not how many. */
export type PublicFrame =
  | Exclude<Frame, { k: 'shortage' }>
  | { k: 'shortage'; type: 'house' | 'hotel'; requester: Seat; space: number; eligible: Seat[]; answered: boolean[]; own: number | null };

export interface Observation {
  schema: 'deedline.obs/1';
  viewer: Seat;
  seq: number;
  turn: number;
  status: GameStatus;
  rulesId: string;
  rulesVersion: string;
  boardId: string;
  boardVersion: string;
  options: GameOptions;
  players: PublicPlayer[];
  order: Seat[];
  active: Seat;
  doubles: number;
  lastDice: [number, number] | null;
  props: (PropState | null)[];
  bank: { houses: number; hotels: number; paidOut: number; received: number };
  decks: Record<DeckId, PublicDeck>;
  stack: PublicFrame[];
  /** Offers where the viewer is the proposer or the recipient. */
  offers: TradeOffer[];
  /** Public counter: ids of offers are announced when made. */
  nextOfferId: number;
  winner: Seat | null;
  eliminated: Seat[];
}

function projectFrame(f: Frame, viewer: Seat): PublicFrame {
  if (f.k === 'shortage') {
    const i = f.eligible.indexOf(viewer);
    return {
      k: 'shortage',
      type: f.type,
      requester: f.requester,
      space: f.space,
      eligible: f.eligible.slice(),
      answered: f.declared.map((d) => d !== null),
      own: i >= 0 ? (f.declared[i] ?? null) : null,
    };
  }
  return structuredCloneFrame(f);
}

function structuredCloneFrame(f: Exclude<Frame, { k: 'shortage' }>): PublicFrame {
  switch (f.k) {
    case 'orderRoll':
      return { ...f, contenders: f.contenders.slice(), rolls: f.rolls.slice() };
    case 'auction':
      return { ...f, item: { ...f.item }, bidders: f.bidders.slice(), passed: f.passed.slice() };
    case 'transferFee':
    case 'opAuctionQueue':
      return { ...f, spaces: f.spaces.slice() } as PublicFrame;
    case 'opPay':
      return { ...f, queue: f.queue.map((e) => ({ ...e })) };
    case 'opShortageSale':
      return { ...f, demand: f.demand.slice() };
    default:
      return { ...f };
  }
}

export function observe(s: GameState, viewer: Seat): Observation {
  const deck = (d: DeckId): PublicDeck => {
    const q = s.decks[d];
    return { size: q.queue.length, unseen: q.unseen, knownTail: q.queue.slice(q.unseen) };
  };
  return {
    schema: 'deedline.obs/1',
    viewer,
    seq: s.seq,
    turn: s.turn,
    status: s.status,
    rulesId: s.rulesId,
    rulesVersion: s.rulesVersion,
    boardId: s.boardId,
    boardVersion: s.boardVersion,
    options: { ...s.options },
    players: s.players.map((p) => ({
      seat: p.seat,
      name: p.name,
      cash: p.cash,
      pos: p.pos,
      inJail: p.inJail,
      jailAttempts: p.jailAttempts,
      bankrupt: p.bankrupt,
      cards: p.cards.slice(),
      mgmt: p.mgmt,
      proposals: p.proposals,
    })),
    order: s.order.slice(),
    active: s.active,
    doubles: s.doubles,
    lastDice: s.lastDice ? [s.lastDice[0], s.lastDice[1]] : null,
    props: s.props.map((p) => (p ? { ...p } : null)),
    bank: { houses: s.bank.houses, hotels: s.bank.hotels, paidOut: s.bank.paidOut, received: s.bank.received },
    decks: { fortune: deck('fortune'), commons: deck('commons') },
    stack: s.stack.map((f) => projectFrame(f, viewer)),
    offers: s.offers
      .filter((o) => viewer !== SPECTATOR && (o.from === viewer || o.to === viewer))
      .map((o) => ({
        ...o,
        give: { cash: o.give.cash, spaces: o.give.spaces.slice(), cards: o.give.cards.slice() },
        take: { cash: o.take.cash, spaces: o.take.spaces.slice(), cards: o.take.cards.slice() },
      })),
    nextOfferId: s.nextOfferId,
    winner: s.winner,
    eliminated: s.eliminated.slice(),
  };
}

/**
 * Filter an event list for a viewer. Offer contents are private to the two
 * parties until a trade settles; settled trades are public.
 */
export function eventsFor<E extends { e: string }>(events: E[], viewer: Seat): E[] {
  return events.filter((ev) => {
    if (ev.e === 'offer' || ev.e === 'offerClosed') {
      const o = ev as unknown as { from: Seat; to: Seat; result?: string };
      // An accepted offer is announced publicly through the 'trade' event.
      return viewer !== SPECTATOR && (o.from === viewer || o.to === viewer);
    }
    return true;
  });
}
