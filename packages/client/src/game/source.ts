// A game source feeds the UI with views and accepts commands. The remote
// source talks to the room server; the local source runs the engine and
// bots in the browser for pass-and-play. The UI never touches engine state
// directly, only the projection for the viewing seat.

import type { Action, EngineContext, GameEvent, LegalSet, Observation, Seat } from '@deedline/engine';
import type { Emote, RoomView, TimerView } from '@deedline/protocol';

export interface LoggedEvent {
  seq: number;
  ev: GameEvent;
}

export interface GameView {
  ctx: EngineContext;
  obs: Observation | null;
  legal: LegalSet | null;
  seat: Seat | null;
  log: LoggedEvent[];
  /** Events from the latest update only, for dice, toasts and sounds. */
  fresh: GameEvent[];
  timer: TimerView | null;
  room: RoomView | null;
  role: 'player' | 'spectator' | 'local';
  connection: 'online' | 'connecting' | 'reconnecting' | 'local';
  emotes: { seat: Seat; emote: Emote; at: number }[];
  /** Local pass-and-play: a different person must take the device. */
  handoff: { seat: Seat; name: string } | null;
  replay: string | null;
}

export interface SendResult {
  ok: boolean;
  code?: string;
  params?: Record<string, number | string>;
}

export type LobbyOp =
  | { op: 'addBot'; level: 'easy' | 'standard' | 'expert' }
  | { op: 'removeSeat'; index: number }
  | { op: 'settings'; settings: Record<string, unknown> }
  | { op: 'start' }
  | { op: 'rename'; name: string };

export interface GameSource {
  subscribe(fn: (v: GameView) => void): () => void;
  current(): GameView;
  send(a: Action): Promise<SendResult>;
  lobby(op: LobbyOp): void;
  emote(e: Emote): void;
  autopilot(on: boolean): void;
  confirmHandoff(): void;
  close(): void;
}

export const LOG_LIMIT = 400;

export function appendLog(log: LoggedEvent[], seq: number, events: GameEvent[]): LoggedEvent[] {
  if (!events.length) return log;
  const next = log.concat(events.map((ev) => ({ seq, ev })));
  return next.length > LOG_LIMIT ? next.slice(next.length - LOG_LIMIT) : next;
}
