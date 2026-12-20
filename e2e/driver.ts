// Protocol-level seat driver for browser tests. Each scripted player keeps a
// WebSocket to the real server (the same protocol the web client speaks),
// tracks its latest projection, and sends commands tagged with the state
// sequence it saw. Browser pages are used for the decisions a person makes
// on screen; the driver handles routine rolling between those moments.

import type { Action, LegalSet, Observation } from '../packages/engine/src/index.ts';
import WebSocket from 'ws';

export interface Snapshot {
  seq: number;
  obs: Observation;
  legal: LegalSet | null;
}

export class SeatDriver {
  readonly url: string;
  readonly room: string;
  readonly token: string;
  seat: number | null = null;
  last: Snapshot | null = null;
  private ws: WebSocket | null = null;
  private readonly waiters = new Set<(seq: number) => void>();
  private nextId = 1;
  private pending = new Map<string, (r: { ok: boolean; code?: string }) => void>();
  readonly captured: { viewer: number; seq: number; obs: Observation }[] = [];
  captureEvery = 0;
  over = false;

  constructor(url: string, room: string, token: string) {
    this.url = url;
    this.room = room;
    this.token = token;
  }

  open(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${this.url}/ws?room=${this.room}`);
      this.ws = ws;
      ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token: this.token })));
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw));
        if (m.t === 'welcome') {
          this.seat = m.seat;
          resolve();
        } else if (m.t === 'state') {
          this.last = { seq: m.seq, obs: m.obs, legal: m.legal };
          if (this.captureEvery && (m.seq % this.captureEvery === 0 || m.events.some((e: { e: string }) => MILESTONE.has(e.e)))) {
            this.captured.push({ viewer: this.seat ?? -1, seq: m.seq, obs: m.obs });
          }
          for (const notify of this.waiters) notify(m.seq);
        } else if (m.t === 'ack' || m.t === 'reject') {
          this.pending.get(m.id)?.(m.t === 'ack' ? { ok: true } : { ok: false, code: m.code });
          this.pending.delete(m.id);
        } else if (m.t === 'over') this.over = true;
      });
      ws.on('error', reject);
    });
  }

  lobby(op: Record<string, unknown>): void {
    this.ws!.send(JSON.stringify({ t: 'lobby', ...op }));
  }

  send(a: Action): Promise<{ ok: boolean; code?: string }> {
    const snap = this.last;
    if (!snap) return Promise.resolve({ ok: false, code: 'noState' });
    const id = `d${this.nextId++}`;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.ws!.send(JSON.stringify({ t: 'cmd', id, seq: snap.seq, action: a }));
    });
  }

  /** Resolve when a state newer than `seq` arrives (or after a timeout). */
  next(seq: number, ms = 5000): Promise<void> {
    if (this.last && this.last.seq > seq) return Promise.resolve();
    return new Promise((resolve) => {
      const settle = () => {
        clearTimeout(timer);
        this.waiters.delete(notify);
        resolve();
      };
      const notify = (observedSeq: number) => {
        if (observedSeq > seq) settle();
      };
      const timer = setTimeout(settle, ms);
      this.waiters.add(notify);
    });
  }

  close(): void {
    this.ws?.close();
  }
}

const MILESTONE = new Set(['auctionStart', 'bid', 'auctionEnd', 'shortage', 'shortageResult', 'place', 'trade', 'mortgage', 'bankrupt', 'gameOver', 'debt']);

export function top(obs: Observation) {
  return obs.stack[obs.stack.length - 1];
}
