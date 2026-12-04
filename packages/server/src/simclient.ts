// A scripted remote player for load, chaos and integration tests.
//
// It speaks the public WebSocket protocol only: it receives its seat's
// projection and legal set, asks a local bot what a person might do, and
// sends commands tagged with the sequence number it saw. It can drop and
// re-establish its connection at random to exercise reconnects.

import type { Agent } from '@deedline/agents';
import { HeuristicAgent, TUNED_HEURISTIC, safeFallback } from '@deedline/agents';
import type { Action, EngineContext, LegalSet, Observation } from '@deedline/engine';
import { Rng, builtinBoard, makeContext, ruleProfile } from '@deedline/engine';
import type { ServerMessage } from '@deedline/protocol';
import WebSocket from 'ws';

export interface SimClientOptions {
  url: string;
  room: string;
  token: string;
  seed: string;
  /** Probability of dropping the connection after receiving a state. */
  dropRate?: number;
  /** Delay before acting, in milliseconds. */
  thinkMs?: number;
  agent?: Agent;
  board?: string;
  rules?: string;
}

export class SimClient {
  readonly o: SimClientOptions;
  private ws: WebSocket | null = null;
  private rng: Rng;
  private agent: Agent;
  private ctx: EngineContext;
  private last: { obs: Observation; legal: LegalSet | null; seq: number } | null = null;
  private pending = false;
  private cmd = 0;
  private stopped = false;
  private rejectStreak = 0;
  private sentSeq = -1;
  errors = 0;
  seat: number | null = null;
  sent = 0;
  acks = 0;
  rejects: Record<string, number> = {};
  reconnects = 0;
  states = 0;
  over = false;
  winner: number | null = null;
  maxStateBytes = 0;
  leaks: string[] = [];

  constructor(o: SimClientOptions) {
    this.o = o;
    this.rng = new Rng(`sim:${o.seed}`);
    this.agent = o.agent ?? new HeuristicAgent(`sim-${o.seed}`, TUNED_HEURISTIC);
    this.ctx = makeContext(builtinBoard(o.board ?? 'harbor'), ruleProfile(o.rules ?? 'classic-2025'));
  }

  start(): void {
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.ws?.close();
  }

  private open(): void {
    if (this.stopped) return;
    const ws = new WebSocket(`${this.o.url}/ws?room=${this.o.room}`);
    this.ws = ws;
    ws.on('open', () => ws.send(JSON.stringify({ t: 'hello', token: this.o.token })));
    ws.on('message', (data) => this.onMessage(String(data)));
    ws.on('close', () => {
      if (this.ws !== ws || this.stopped || this.over) return;
      this.reconnects++;
      setTimeout(() => this.open(), 20 + this.rng.int(200));
    });
    ws.on('error', () => { });
  }

  private onMessage(text: string): void {
    const m = JSON.parse(text) as ServerMessage;
    switch (m.t) {
      case 'welcome':
        this.seat = m.seat;
        this.agent.reset?.(m.seat ?? 0, m.room.seats.length);
        break;
      case 'state': {
        this.states++;
        this.maxStateBytes = Math.max(this.maxStateBytes, text.length);
        this.checkPrivacy(m.obs, text);
        if (this.agent.notify) this.agent.notify(m.events);
        this.last = { obs: m.obs, legal: m.legal, seq: m.seq };
        this.pending = false;
        this.rejectStreak = 0;
        if (this.o.dropRate && this.rng.float() < this.o.dropRate && !this.over) {
          this.ws?.terminate();
          return;
        }
        this.schedule();
        break;
      }
      case 'ack':
        this.acks++;
        break;
      case 'reject':
        this.rejects[m.code] = (this.rejects[m.code] ?? 0) + 1;
        if (m.code !== 'stale' && m.code !== 'duplicate') this.rejectStreak++;
        this.pending = false;
        // A stale command means a newer state is on its way or already here;
        // otherwise nothing changed on the server, so retry now.
        if (m.code === 'rateLimited') setTimeout(() => this.schedule(), 250);
        else if (m.code !== 'stale' || (this.last && this.last.seq === this.sentSeq)) this.schedule();
        break;
      case 'error':
        // Rate limited or a transient server error: back off, then retry.
        this.errors++;
        this.pending = false;
        setTimeout(() => this.schedule(), 250);
        break;
      case 'over':
        this.over = true;
        this.winner = m.winner;
        this.ws?.close();
        break;
      default:
        break;
    }
  }

  /** The projection must never carry hidden state. */
  private checkPrivacy(obs: Observation, raw: string): void {
    if ((obs as unknown as { rng?: unknown }).rng !== undefined || raw.includes('"rng"')) this.leaks.push('rng in observation');
    for (const d of ['fortune', 'commons'] as const) {
      if ('queue' in (obs.decks[d] as object)) this.leaks.push(`deck ${d} order in observation`);
    }
    for (const o of obs.offers) if (o.from !== this.seat && o.to !== this.seat) this.leaks.push(`foreign offer ${o.id}`);
  }

  private schedule(): void {
    const snap = this.last;
    if (!snap || !snap.legal || this.pending) return;
    setTimeout(() => this.act(snap.seq), this.o.thinkMs ?? 0);
  }

  private act(seq: number): void {
    const snap = this.last;
    if (!snap || !snap.legal || snap.seq !== seq || this.pending || this.over || this.seat === null) return;
    if (!snap.legal.mustAct && !snap.legal.respond.length) return;
    let a: Action | null = null;
    if (this.rejectStreak >= 2) a = safeFallback(snap.legal);
    else {
      try {
        a = this.agent.act({ ctx: this.ctx, obs: snap.obs, legal: snap.legal, seat: this.seat, rng: this.rng });
      } catch {
        a = null;
      }
    }
    if (!a) return;
    // Occasionally resend an old command id or an old sequence number to
    // exercise duplicate and stale rejection.
    const id = this.rng.float() < 0.02 && this.cmd > 0 ? `c${this.cmd - 1}` : `c${this.cmd++}`;
    const s = this.rng.float() < 0.02 ? seq - 1 : seq;
    this.pending = true;
    this.sent++;
    this.sentSeq = seq;
    this.ws?.send(JSON.stringify({ t: 'cmd', id, seq: s, action: a }));
  }
}
