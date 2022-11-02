// Core identifiers and data shapes shared by every part of the engine.
//
// Units: all money is an integer count of play-money units. Positions are
// indices into BoardConfig.spaces. A seat is an index into GameState.players
// and never changes during a game. The bank is written as BANK (-1) wherever a
// seat or the bank can appear.

export type Seat = number;
export type SpaceIdx = number;
export type CardId = string;
export type Money = number;
export type DeckId = 'fortune' | 'commons';

export const BANK = -1;
export type Party = Seat; // a seat, or BANK

export type BuildingType = 'house' | 'hotel';

// Street levels: 0 = unimproved, 1..4 = houses, 5 = hotel.
export const HOTEL_LEVEL = 5;
export const MAX_HOUSES = 4;

export interface PlayerState {
  seat: Seat;
  name: string;
  cash: Money;
  pos: SpaceIdx;
  inJail: boolean;
  /** Failed doubles attempts during the current jail stay. */
  jailAttempts: number;
  bankrupt: boolean;
  /** Get-out-of-jail cards held, in the order they were obtained. */
  cards: CardId[];
  /** Management actions used during the current turn (safety limit, not a rule). */
  mgmt: number;
  /** Trade proposals made during the current turn (safety limit, not a rule). */
  proposals: number;
}

export interface PropState {
  /** Owning seat, or BANK when unowned. */
  owner: Party;
  mortgaged: boolean;
  /** 0..5 for streets; always 0 for transit and utilities. */
  level: number;
}

/**
 * A deck is a queue: index 0 is the top. The first `unseen` entries have
 * never been revealed and their order is private. Everything after them was
 * returned to the bottom in public view, so its order is public knowledge.
 */
export interface DeckState {
  queue: CardId[];
  unseen: number;
}

export interface BankState {
  houses: number;
  hotels: number;
  /** Cumulative money paid out by the bank (salary, receipts, mortgages, sales). */
  paidOut: Money;
  /** Cumulative money received by the bank (taxes, purchases, fees, bids). */
  received: Money;
}

export interface TradeSide {
  cash: Money;
  spaces: SpaceIdx[];
  cards: CardId[];
}

export interface TradeOffer {
  id: number;
  from: Seat;
  to: Seat;
  /** What the proposer hands over. */
  give: TradeSide;
  /** What the proposer asks for in return. */
  take: TradeSide;
  turn: number;
  seq: number;
  /** Asset fingerprint at proposal time; acceptance fails if it changed. */
  fingerprint: string;
  counterTo: number | null;
}

export type AuctionItem =
  | { kind: 'deed'; space: SpaceIdx }
  | { kind: 'building'; type: BuildingType };

export type AuctionReason = 'declined' | 'bankruptcy' | 'shortage';

export type LandingMod = 'none' | 'transitDouble' | 'utilityTen';

/**
 * Continuation frames. Decision frames wait for a seat's command; operation
 * frames (marked op) are executed by the scheduler without input. The stack
 * top is the last element.
 */
export type Frame =
  | { k: 'orderRoll'; round: number; contenders: Seat[]; rolls: (number | null)[] }
  | { k: 'turn'; step: 'pre' | 'post'; rolled: boolean }
  | { k: 'buy'; seat: Seat; space: SpaceIdx }
  | {
    k: 'auction';
    item: AuctionItem;
    reason: AuctionReason;
    bidders: Seat[];
    high: Money;
    leader: Party;
    passed: Seat[];
    bids: number;
  }
  | { k: 'debt'; debtor: Seat; creditor: Party; amount: Money; reason: string }
  | { k: 'shortage'; type: BuildingType; requester: Seat; space: SpaceIdx; eligible: Seat[]; declared: (number | null)[] }
  | { k: 'place'; seat: Seat; type: BuildingType; price: Money }
  | { k: 'transferFee'; seat: Seat; spaces: SpaceIdx[] }
  | { k: 'opLand'; seat: Seat; space: SpaceIdx; mod: LandingMod; dice: number }
  | { k: 'opPay'; queue: PayEntry[] }
  | { k: 'opAuctionQueue'; spaces: SpaceIdx[] }
  | { k: 'opShortageSale'; type: BuildingType; demand: number[]; remaining: number }
  | { k: 'opJailMove'; seat: Seat; total: number }
  | { k: 'opEndTurn' };

export interface PayEntry {
  from: Party;
  to: Party;
  amount: Money;
  reason: string;
}

export type FrameKind = Frame['k'];

export type GameStatus = 'order' | 'playing' | 'finished' | 'capped';

export interface GameOptions {
  /** Stop and mark the game capped (censored) after this many turns; null = no cap. */
  turnCap: number | null;
  /** Safety limit on management actions per seat per turn. */
  managementCap: number;
  /** Safety limit on trade proposals per seat per turn. */
  proposalCap: number;
  /** Open offers expire after this many turn starts. */
  offerTtlTurns: number;
  /** Maximum simultaneously open offers in the game. */
  maxOpenOffers: number;
}

export interface GameState {
  schema: 'deedline.state/1';
  engineVersion: string;
  rulesId: string;
  rulesVersion: string;
  boardId: string;
  boardVersion: string;
  options: GameOptions;
  /** Private: the generator state. Never projected. */
  rng: [number, number, number, number];
  seq: number;
  turn: number;
  status: GameStatus;
  players: PlayerState[];
  order: Seat[];
  active: Seat;
  doubles: number;
  lastDice: [number, number] | null;
  props: (PropState | null)[];
  bank: BankState;
  decks: Record<DeckId, DeckState>;
  stack: Frame[];
  offers: TradeOffer[];
  nextOfferId: number;
  /** Seats that declined a shortage claim this turn, per building type. */
  waivers: { house: Seat[]; hotel: Seat[] };
  winner: Seat | null;
  eliminated: Seat[];
}

export type Action =
  | { t: 'rollOrder' }
  | { t: 'roll' }
  | { t: 'payJailFine' }
  | { t: 'useJailCard' }
  | { t: 'buy' }
  | { t: 'decline' }
  | { t: 'bid'; amount: Money }
  | { t: 'pass' }
  | { t: 'build'; space: SpaceIdx }
  | { t: 'sell'; space: SpaceIdx }
  | { t: 'sellGroup'; group: string; levels: number[] }
  | { t: 'mortgage'; space: SpaceIdx }
  | { t: 'unmortgage'; space: SpaceIdx }
  | { t: 'propose'; to: Seat; give: TradeSide; take: TradeSide; counterTo?: number | null }
  | { t: 'respond'; offer: number; accept: boolean }
  | { t: 'cancelOffer'; offer: number }
  | { t: 'declare'; count: number }
  | { t: 'place'; space: SpaceIdx }
  | { t: 'feeChoice'; space: SpaceIdx; unmortgage: boolean }
  | { t: 'payDebt' }
  | { t: 'bankrupt' }
  | { t: 'endTurn' }
  | { t: 'resign' };

export type ActionType = Action['t'];

export type GameEvent =
  | { e: 'orderRoll'; seat: Seat; d: [number, number] }
  | { e: 'orderTie'; seats: Seat[] }
  | { e: 'orderDecided'; order: Seat[] }
  | { e: 'turn'; seat: Seat; turn: number }
  | { e: 'dice'; seat: Seat; d: [number, number]; purpose: 'move' | 'jail' | 'utility' }
  | { e: 'move'; seat: Seat; from: SpaceIdx; to: SpaceIdx; via: 'roll' | 'card' | 'jail' }
  | { e: 'salary'; seat: Seat; amount: Money }
  | { e: 'transfer'; from: Party; to: Party; amount: Money; reason: string }
  | { e: 'buy'; seat: Seat; space: SpaceIdx; price: Money }
  | { e: 'auctionStart'; item: AuctionItem; reason: AuctionReason; bidders: Seat[] }
  | { e: 'bid'; seat: Seat; amount: Money }
  | { e: 'pass'; seat: Seat; auto: boolean }
  | { e: 'auctionEnd'; item: AuctionItem; winner: Party; amount: Money }
  | { e: 'card'; seat: Seat; deck: DeckId; card: CardId }
  | { e: 'cardReturned'; deck: DeckId; card: CardId }
  | { e: 'jail'; seat: Seat; reason: 'space' | 'card' | 'doubles' }
  | { e: 'jailFree'; seat: Seat; how: 'fine' | 'card' | 'doubles' | 'forcedFine' }
  | { e: 'jailStay'; seat: Seat; attempts: number }
  | { e: 'build'; seat: Seat; space: SpaceIdx; level: number }
  | { e: 'sell'; seat: Seat; space: SpaceIdx; level: number }
  | { e: 'mortgage'; seat: Seat; space: SpaceIdx; amount: Money }
  | { e: 'unmortgage'; seat: Seat; space: SpaceIdx; amount: Money }
  | { e: 'debt'; seat: Seat; creditor: Party; amount: Money; reason: string }
  | { e: 'debtPaid'; seat: Seat; creditor: Party; amount: Money }
  | { e: 'bankrupt'; seat: Seat; creditor: Party }
  | { e: 'offer'; id: number; from: Seat; to: Seat }
  | { e: 'offerClosed'; id: number; from: Seat; to: Seat; result: 'accepted' | 'declined' | 'cancelled' | 'expired' | 'stale' | 'void' }
  | { e: 'trade'; id: number; from: Seat; to: Seat; give: TradeSide; take: TradeSide }
  | { e: 'shortage'; type: BuildingType; requester: Seat; available: number }
  | { e: 'shortageResult'; type: BuildingType; demand: number; contested: boolean }
  | { e: 'place'; seat: Seat; space: SpaceIdx; type: BuildingType; price: Money }
  | { e: 'fee'; seat: Seat; space: SpaceIdx; amount: Money; unmortgaged: boolean }
  | { e: 'resign'; seat: Seat }
  | { e: 'capped'; turn: number }
  | { e: 'gameOver'; winner: Seat };
