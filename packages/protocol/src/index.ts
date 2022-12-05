// Messages exchanged over the room WebSocket and the REST API.
//
// Every inbound message is parsed by parseClientMessage(), which rejects
// unknown types, wrong field types and oversized payloads before anything
// else touches them. Commands carry the sequence number of the state the
// client was looking at; the server rejects a command for an older state
// as stale and a repeated command id as a duplicate.

import type { Action, GameEvent, LegalSet, Observation, Seat } from '@deedline/engine';

export const PROTOCOL_VERSION = 1;
export const MAX_MESSAGE_BYTES = 16_384;
export const EMOTES = ['wave', 'nice', 'oops', 'think', 'cheer', 'sigh'] as const;
export type Emote = (typeof EMOTES)[number];

export type SeatKind = 'human' | 'bot' | 'open';
export type BotLevel = 'easy' | 'standard' | 'expert';

export interface SeatView {
  index: number;
  kind: SeatKind;
  name: string;
  bot?: BotLevel;
  connected: boolean;
  /** A bot is currently playing this human seat (by consent or after disconnect). */
  autopilot: boolean;
  isHost: boolean;
}

export interface RoomSettings {
  board: string;
  rules: string;
  /** Seconds per decision; 0 disables the timer. Timeouts are a room rule, not a game rule. */
  turnSeconds: number;
  /** Let a bot play for a disconnected player after the grace period. */
  takeoverOnDisconnect: boolean;
  /** Milliseconds between bot moves so humans can follow. */
  botDelayMs: number;
  /**
   * Optional turn limit. Not a classic rule: a game that reaches it ends with
   * no winner and is recorded as capped. Null (the default) plays to the end.
   */
  turnCap: number | null;
}

export interface RoomView {
  id: string;
  name: string;
  phase: 'lobby' | 'playing' | 'finished';
  privacy: 'invite' | 'open';
  settings: RoomSettings;
  seats: SeatView[];
  spectators: number;
  commitment: string | null;
  replayAvailable: boolean;
}

export interface TimerView {
  seat: Seat;
  deadline: number;
  seconds: number;
}

export type ClientMessage =
  | { t: 'hello'; token: string; since?: number }
  | { t: 'cmd'; id: string; seq: number; action: Action }
  | { t: 'lobby'; op: 'addBot'; level: BotLevel }
  | { t: 'lobby'; op: 'removeSeat'; index: number }
  | { t: 'lobby'; op: 'settings'; settings: Partial<RoomSettings> }
  | { t: 'lobby'; op: 'start' }
  | { t: 'lobby'; op: 'rename'; name: string }
  | { t: 'emote'; emote: Emote }
  | { t: 'autopilot'; on: boolean }
  | { t: 'resync' }
  | { t: 'ping'; at: number };

export type ServerMessage =
  | { t: 'welcome'; protocol: number; seat: Seat | null; role: 'player' | 'spectator'; room: RoomView }
  | { t: 'room'; room: RoomView }
  | { t: 'state'; seq: number; obs: Observation; events: GameEvent[]; legal: LegalSet | null; timer: TimerView | null }
  | { t: 'ack'; id: string; seq: number }
  | { t: 'reject'; id: string; code: string; params?: Record<string, number | string> }
  | { t: 'emote'; seat: Seat; emote: Emote }
  | { t: 'over'; winner: Seat | null; replay: string }
  | { t: 'pong'; at: number }
  | { t: 'error'; message: string };

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProtocolError';
  }
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x);
const isStr = (x: unknown, max = 256): x is string => typeof x === 'string' && x.length <= max;

const ACTION_TYPES = new Set([
  'rollOrder', 'roll', 'payJailFine', 'useJailCard', 'buy', 'decline', 'bid', 'pass', 'build', 'sell', 'sellGroup',
  'mortgage', 'unmortgage', 'propose', 'respond', 'cancelOffer', 'declare', 'place', 'feeChoice', 'payDebt', 'bankrupt', 'endTurn', 'resign',
]);

function checkSide(x: unknown): boolean {
  return isObj(x) && isInt(x.cash) && Array.isArray(x.spaces) && x.spaces.length <= 28 && x.spaces.every(isInt) && Array.isArray(x.cards) && x.cards.length <= 4 && x.cards.every((c) => isStr(c, 16));
}

/** Shape check for an action; legality is decided by the engine. */
export function checkActionShape(a: unknown): a is Action {
  if (!isObj(a) || !isStr(a.t, 32) || !ACTION_TYPES.has(a.t)) return false;
  switch (a.t) {
    case 'bid':
      return isInt(a.amount);
    case 'build':
    case 'sell':
    case 'mortgage':
    case 'unmortgage':
    case 'place':
      return isInt(a.space);
    case 'sellGroup':
      return isStr(a.group, 40) && Array.isArray(a.levels) && a.levels.length <= 4 && a.levels.every(isInt);
    case 'propose':
      return isInt(a.to) && checkSide(a.give) && checkSide(a.take) && (a.counterTo === undefined || a.counterTo === null || isInt(a.counterTo));
    case 'respond':
      return isInt(a.offer) && typeof a.accept === 'boolean';
    case 'cancelOffer':
      return isInt(a.offer);
    case 'declare':
      return isInt(a.count);
    case 'feeChoice':
      return isInt(a.space) && typeof a.unmortgage === 'boolean';
    default:
      return Object.keys(a).length === 1;
  }
}

export function parseClientMessage(raw: string | Buffer): ClientMessage {
  const text = typeof raw === 'string' ? raw : raw.toString('utf8');
  if (text.length > MAX_MESSAGE_BYTES) throw new ProtocolError('message too large');
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    throw new ProtocolError('message is not JSON');
  }
  if (!isObj(m) || !isStr(m.t, 16)) throw new ProtocolError('message needs a type');
  switch (m.t) {
    case 'hello':
      if (!isStr(m.token, 128) || (m.since !== undefined && !isInt(m.since))) throw new ProtocolError('bad hello');
      return m as ClientMessage;
    case 'cmd':
      if (!isStr(m.id, 64) || !isInt(m.seq) || !checkActionShape(m.action)) throw new ProtocolError('bad command');
      return m as ClientMessage;
    case 'lobby': {
      const op = m.op;
      if (op === 'addBot' && (m.level === 'easy' || m.level === 'standard' || m.level === 'expert')) return m as ClientMessage;
      if (op === 'removeSeat' && isInt(m.index)) return m as ClientMessage;
      if (op === 'start') return m as ClientMessage;
      if (op === 'rename' && isStr(m.name, 24)) return m as ClientMessage;
      if (op === 'settings' && isObj(m.settings)) {
        const s = m.settings;
        const ok =
          (s.board === undefined || isStr(s.board, 40)) &&
          (s.turnSeconds === undefined || (isInt(s.turnSeconds) && s.turnSeconds >= 0 && s.turnSeconds <= 600)) &&
          (s.takeoverOnDisconnect === undefined || typeof s.takeoverOnDisconnect === 'boolean') &&
          (s.botDelayMs === undefined || (isInt(s.botDelayMs) && s.botDelayMs >= 0 && s.botDelayMs <= 5000)) &&
          (s.turnCap === undefined || s.turnCap === null || (isInt(s.turnCap) && s.turnCap >= 20 && s.turnCap <= 5000)) &&
          (s.rules === undefined || isStr(s.rules, 40));
        if (ok) return m as ClientMessage;
      }
      throw new ProtocolError('bad lobby message');
    }
    case 'emote':
      if (!(EMOTES as readonly string[]).includes(String(m.emote))) throw new ProtocolError('unknown emote');
      return m as ClientMessage;
    case 'autopilot':
      if (typeof m.on !== 'boolean') throw new ProtocolError('bad autopilot');
      return m as ClientMessage;
    case 'resync':
      return { t: 'resync' };
    case 'ping':
      if (!isInt(m.at)) throw new ProtocolError('bad ping');
      return m as ClientMessage;
    default:
      throw new ProtocolError(`unknown message type ${String(m.t)}`);
  }
}

/** REST shapes. */
export interface CreateRoomRequest {
  name: string;
  privacy: 'invite' | 'open';
  bots?: BotLevel[];
  settings?: Partial<RoomSettings>;
  /** Start immediately once created (quick play). */
  autostart?: boolean;
}

export interface JoinResponse {
  roomId: string;
  token: string;
  invite: string;
  seat: Seat | null;
  role: 'player' | 'spectator';
}

export function sanitizeName(raw: unknown): string {
  const s = typeof raw === 'string' ? raw : '';
  // Keep letters, digits, spaces and a few separators; collapse whitespace.
  const clean = s.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return clean || 'Player';
}
