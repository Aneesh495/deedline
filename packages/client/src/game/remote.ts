// Remote game source over the room WebSocket.
//
// Reconnects with exponential backoff and re-authenticates with the same
// token; the server then sends a full projection, so nothing is lost. Each
// command carries a unique id and the sequence number of the state the
// player was looking at, and its promise resolves on ack or reject.

import type { Action, EngineContext } from '@deedline/engine';
import { builtinBoard, makeContext, ruleProfile, CLASSIC_2025, HARBOR } from '@deedline/engine';
import type { Emote, ServerMessage } from '@deedline/protocol';
import type { GameSource, GameView, LobbyOp, SendResult } from './source.ts';
import { appendLog } from './source.ts';

export interface RemoteOptions {
  room: string;
  token: string;
}

export class RemoteSource implements GameSource {
  private ws: WebSocket | null = null;
  private view: GameView;
  private subs = new Set<(v: GameView) => void>();
  private pending = new Map<string, (r: SendResult) => void>();
  private nextId = 1;
  private backoff = 300;
  private closed = false;
  private readonly o: RemoteOptions;

  constructor(o: RemoteOptions) {
    this.o = o;
    this.view = {
      ctx: makeContext(HARBOR, CLASSIC_2025),
      obs: null,
      legal: null,
      seat: null,
      log: [],
      fresh: [],
      timer: null,
      room: null,
      role: 'player',
      connection: 'connecting',
      emotes: [],
      handoff: null,
      replay: null,
    };
    this.open();
  }

  private open(): void {
    if (this.closed) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws?room=${encodeURIComponent(this.o.room)}`);
    this.ws = ws;
    ws.onopen = () => {
      this.backoff = 300;
      ws.send(JSON.stringify({ t: 'hello', token: this.o.token }));
    };
    ws.onmessage = (e) => this.onMessage(JSON.parse(String(e.data)) as ServerMessage);
    ws.onclose = () => {
      if (this.ws !== ws || this.closed) return;
      for (const [, resolve] of this.pending) resolve({ ok: false, code: 'disconnected' });
      this.pending.clear();
      this.update({ connection: 'reconnecting' });
      setTimeout(() => this.open(), this.backoff);
      this.backoff = Math.min(8000, this.backoff * 2);
    };
  }

  private ctxFor(board: string, rules: string): EngineContext {
    try {
      return makeContext(builtinBoard(board), ruleProfile(rules));
    } catch {
      return this.view.ctx;
    }
  }

  private onMessage(m: ServerMessage): void {
    switch (m.t) {
      case 'welcome':
        this.update({ seat: m.seat, role: m.role, room: m.room, connection: 'online', ctx: this.ctxFor(m.room.settings.board, m.room.settings.rules) });
        break;
      case 'room':
        this.update({ room: m.room, ctx: this.ctxFor(m.room.settings.board, m.room.settings.rules), ...(m.room.replayAvailable ? { replay: `/replay/${m.room.id}` } : {}) });
        break;
      case 'state':
        this.update({ obs: m.obs, legal: m.legal, timer: m.timer, fresh: m.events, log: appendLog(this.view.log, m.seq, m.events) });
        break;
      case 'ack': {
        this.pending.get(m.id)?.({ ok: true });
        this.pending.delete(m.id);
        break;
      }
      case 'reject': {
        this.pending.get(m.id)?.({ ok: false, code: m.code, ...(m.params ? { params: m.params } : {}) });
        this.pending.delete(m.id);
        break;
      }
      case 'emote': {
        const now = Date.now();
        this.update({ emotes: [...this.view.emotes.filter((x) => now - x.at < 4000), { seat: m.seat, emote: m.emote, at: now }] });
        break;
      }
      case 'over':
        this.update({ replay: `/replay/${this.o.room}` });
        break;
      case 'error':
        break;
      case 'pong':
        break;
    }
  }

  private update(p: Partial<GameView>): void {
    this.view = { ...this.view, ...p };
    for (const fn of this.subs) fn(this.view);
  }

  subscribe(fn: (v: GameView) => void): () => void {
    this.subs.add(fn);
    fn(this.view);
    return () => this.subs.delete(fn);
  }

  current(): GameView {
    return this.view;
  }

  send(a: Action): Promise<SendResult> {
    const ws = this.ws;
    const obs = this.view.obs;
    if (!ws || ws.readyState !== WebSocket.OPEN || !obs) return Promise.resolve({ ok: false, code: 'disconnected' });
    const id = `c${Date.now().toString(36)}-${this.nextId++}`;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      ws.send(JSON.stringify({ t: 'cmd', id, seq: obs.seq, action: a }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve({ ok: false, code: 'timeout' });
        }
      }, 10_000);
    });
  }

  lobby(op: LobbyOp): void {
    this.ws?.send(JSON.stringify({ t: 'lobby', ...op }));
  }

  emote(e: Emote): void {
    this.ws?.send(JSON.stringify({ t: 'emote', emote: e }));
  }

  autopilot(on: boolean): void {
    this.ws?.send(JSON.stringify({ t: 'autopilot', on }));
  }

  confirmHandoff(): void {}

  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}
