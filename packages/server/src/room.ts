// One authoritative room.
//
// The room owns the only copy of the game state. Clients send commands; the
// room checks identity, sequence number and duplicate ids, lets the engine
// validate and apply the command, appends it to the journal, and sends every
// connection the projection for its own seat. Bots and timeouts are just
// other sources of commands that go through the same path.
//
// Timeouts are a room rule, separate from the game rules: when a human's
// decision timer runs out the room plays the standard bot's choice for that
// one decision (or the safe fallback) and labels it in the event stream.

import { randomBytes } from 'node:crypto';
import type { Agent } from '@deedline/agents';
import { agentRng, safeFallback, safeOfferReply } from '@deedline/agents';
import type { Action, EngineContext, GameEvent, GameState, JournalEntry, JournalHeader, Seat } from '@deedline/engine';
import {
  RuleError,
  SPECTATOR,
  apply,
  builtinBoard,
  decisionSeats,
  eventsFor,
  isOver,
  legalSet,
  makeContext,
  makeHeader,
  makeSnapshot,
  newGame,
  observe,
  replayJournal,
  restore,
  ruleProfile,
  stateHash,
  validate,
} from '@deedline/engine';
import type { BotLevel, ClientMessage, Emote, RoomSettings, RoomView, SeatKind, SeatView, ServerMessage, TimerView } from '@deedline/protocol';
import { sanitizeName } from '@deedline/protocol';
import type { BotFactory } from './bots.ts';
import { TokenBucket } from './limits.ts';
import type { RoomMeta, RoomSecret, RoomStore } from './store.ts';
import { hashToken } from './store.ts';

export interface Conn {
  readonly id: number;
  send(m: ServerMessage): void;
  close(code?: number, reason?: string): void;
}

interface Seat_ {
  index: number;
  kind: SeatKind;
  name: string;
  bot?: BotLevel;
  tokenHash?: string;
  conns: Set<Conn>;
  autopilot: 'off' | 'consent' | 'disconnect';
  lastSeen: number;
  recentIds: string[];
  agent: Agent | null;
}

export const DEFAULT_SETTINGS: RoomSettings = { board: 'harbor', rules: 'classic-2025', turnSeconds: 90, takeoverOnDisconnect: true, botDelayMs: 450, turnCap: null };

const SNAPSHOT_EVERY = 200;
const MAX_SEATS = 6;
const DISCONNECT_GRACE_MS = 20_000;
const OFF_TURN_ACTIONS = 4;
const BOT_ACTIONS_PER_DECISION = 16;

export interface RoomDeps {
  store: RoomStore;
  bots: BotFactory;
  now: () => number;
  /** Override timers in tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

export class Room {
  readonly id: string;
  name: string;
  privacy: 'invite' | 'open';
  settings: RoomSettings;
  phase: 'lobby' | 'playing' | 'finished' = 'lobby';
  private seats: Seat_[] = [];
  private hostSeat: number | null = null;
  private invite: string;
  private spectatorHashes: string[] = [];
  private spectators = new Set<Conn>();
  private connRole = new Map<Conn, { seat: Seat | null }>();
  private ctx: EngineContext | null = null;
  private state: GameState | null = null;
  private header: JournalHeader | null = null;
  private seed: string | null = null;
  private salt: string | null = null;
  private entries: JournalEntry[] = [];
  private decisionTimer: unknown = null;
  private decisionDeadline: { seat: Seat; at: number; seq: number } | null = null;
  private botTimer: unknown = null;
  private graceTimers = new Map<number, unknown>();
  private polledTurn = -1;
  private emoteBuckets = new Map<number, TokenBucket>();
  private readonly deps: RoomDeps;
  private createdAt: string;
  private finishedAt: string | undefined;
  /** Commands applied, for metrics. */
  commands = 0;

  constructor(deps: RoomDeps, id: string, name: string, privacy: 'invite' | 'open', settings: RoomSettings, invite: string) {
    this.deps = deps;
    this.id = id;
    this.name = name;
    this.privacy = privacy;
    this.settings = settings;
    this.invite = invite;
    this.createdAt = new Date(deps.now()).toISOString();
  }

  // ------------------------------------------------------------ persistence

  meta(): RoomMeta {
    return {
      schema: 'deedline.room/1',
      id: this.id,
      name: this.name,
      privacy: this.privacy,
      createdAt: this.createdAt,
      phase: this.phase,
      settings: this.settings,
      seats: this.seats.map((s) => ({ index: s.index, kind: s.kind, name: s.name, ...(s.bot ? { bot: s.bot } : {}), ...(s.tokenHash ? { tokenHash: s.tokenHash } : {}) })),
      hostSeat: this.hostSeat,
      header: this.header,
      ...(this.finishedAt ? { finishedAt: this.finishedAt } : {}),
    };
  }

  secret(): RoomSecret {
    return { invite: this.invite, seed: this.seed, salt: this.salt, spectatorTokenHashes: this.spectatorHashes };
  }

  persistMeta(): void {
    this.deps.store.saveMeta(this.meta());
  }

  /** Rebuild a room from disk, verifying the journal against its hashes. */
  static restoreFrom(deps: RoomDeps, id: string): Room {
    const { meta, secret, entries, snapshot, journalRepair } = deps.store.load(id);
    const room = new Room(deps, meta.id, meta.name, meta.privacy, meta.settings, secret.invite);
    room.createdAt = meta.createdAt;
    room.finishedAt = meta.finishedAt;
    room.hostSeat = meta.hostSeat;
    room.spectatorHashes = secret.spectatorTokenHashes;
    room.seats = meta.seats.map((s) => ({
      index: s.index,
      kind: s.kind,
      name: s.name,
      ...(s.bot ? { bot: s.bot } : {}),
      ...(s.tokenHash ? { tokenHash: s.tokenHash } : {}),
      conns: new Set(),
      autopilot: 'off' as const,
      lastSeen: deps.now(),
      recentIds: [],
      agent: null,
    }));
    room.phase = meta.phase;
    if (meta.header && secret.seed && secret.salt) {
      room.header = meta.header;
      room.seed = secret.seed;
      room.salt = secret.salt;
      room.ctx = makeContext(builtinBoard(meta.settings.board), ruleProfile(meta.settings.rules));
      room.entries = entries;
      if (snapshot && snapshot.seq <= entries.length) {
        room.state = restore(room.ctx, snapshot.text, entries.slice(snapshot.seq));
      } else {
        room.state = replayJournal(builtinBoard(meta.settings.board), ruleProfile(meta.settings.rules), meta.header, secret.seed, entries);
      }
      // A crash can land after the terminal append and before the phase write.
      // The verified end state determines replay availability.
      if (isOver(room.state)) {
        if (room.phase !== 'finished') room.finish();
      } else {
        if (room.phase === 'finished') throw new Error('finished room has a nonterminal journal');
        if (room.phase === 'playing') {
          room.makeAgents();
          for (const seat of room.seats) if (seat.kind === 'human') room.scheduleTakeover(seat);
          room.schedule();
        }
      }
    }
    if (journalRepair !== null) deps.store.repairJournal(id, journalRepair);
    return room;
  }

  // ------------------------------------------------------------ membership

  private findSeatByToken(token: string): Seat_ | undefined {
    const h = hashToken(token);
    return this.seats.find((s) => s.tokenHash === h);
  }

  checkInvite(code: string): boolean {
    return this.privacy === 'open' || code === this.invite;
  }

  inviteCode(): string {
    return this.invite;
  }

  /** Claim a seat; returns a fresh secret token, or null if the room cannot take another player. */
  join(rawName: string): { token: string; seat: Seat } | null {
    if (this.phase !== 'lobby' || this.seats.length >= MAX_SEATS) return null;
    const token = randomBytes(24).toString('hex');
    const index = this.seats.length;
    this.seats.push({ index, kind: 'human', name: sanitizeName(rawName), tokenHash: hashToken(token), conns: new Set(), autopilot: 'off', lastSeen: this.deps.now(), recentIds: [], agent: null });
    if (this.hostSeat === null) this.hostSeat = index;
    this.persistMeta();
    this.broadcastRoom();
    return { token, seat: index };
  }

  spectate(): string {
    const token = randomBytes(24).toString('hex');
    this.spectatorHashes.push(hashToken(token));
    if (this.spectatorHashes.length > 64) this.spectatorHashes.shift();
    this.deps.store.saveSecret(this.id, this.secret());
    return token;
  }

  attach(conn: Conn, token: string): boolean {
    const seat = this.findSeatByToken(token);
    if (seat) {
      seat.conns.add(conn);
      seat.lastSeen = this.deps.now();
      this.connRole.set(conn, { seat: seat.index });
      const g = this.graceTimers.get(seat.index);
      if (g) {
        this.clear(g);
        this.graceTimers.delete(seat.index);
      }
      if (seat.autopilot === 'disconnect') seat.autopilot = 'off';
      if (this.hostSeat === null) {
        this.hostSeat = seat.index;
        this.persistMeta();
      }
      conn.send({ t: 'welcome', protocol: 1, seat: seat.index, role: 'player', room: this.view() });
    } else if (this.spectatorHashes.includes(hashToken(token))) {
      this.spectators.add(conn);
      this.connRole.set(conn, { seat: null });
      conn.send({ t: 'welcome', protocol: 1, seat: null, role: 'spectator', room: this.view() });
    } else {
      return false;
    }
    this.broadcastRoom();
    if (this.state) this.sendState(conn, []);
    this.schedule();
    return true;
  }

  detach(conn: Conn): void {
    const role = this.connRole.get(conn);
    this.connRole.delete(conn);
    this.spectators.delete(conn);
    if (!role || role.seat === null) return;
    const seat = this.seats[role.seat]!;
    seat.conns.delete(conn);
    if (seat.conns.size) return;
    seat.lastSeen = this.deps.now();
    // Host leaves: pass the role to the next connected human.
    if (this.hostSeat === seat.index) {
      const next = this.seats.find((s) => s.kind === 'human' && s.conns.size > 0);
      this.hostSeat = next ? next.index : this.hostSeat;
    }
    this.scheduleTakeover(seat);
    this.persistMeta();
    this.broadcastRoom();
  }

  private scheduleTakeover(seat: Seat_): void {
    if (this.phase !== 'playing' || !this.settings.takeoverOnDisconnect || this.graceTimers.has(seat.index)) return;
    const handle = this.timer(() => {
      this.graceTimers.delete(seat.index);
      if (this.phase !== 'playing' || seat.conns.size || seat.autopilot !== 'off') return;
      seat.autopilot = 'disconnect';
      this.broadcastRoom();
      this.schedule();
    }, DISCONNECT_GRACE_MS);
    this.graceTimers.set(seat.index, handle);
  }

  // ------------------------------------------------------------ messages

  handle(conn: Conn, m: ClientMessage): void {
    const role = this.connRole.get(conn);
    if (!role) {
      conn.send({ t: 'error', message: 'say hello first' });
      return;
    }
    const seat = role.seat === null ? null : this.seats[role.seat]!;
    switch (m.t) {
      case 'cmd':
        if (!seat) return conn.send({ t: 'reject', id: m.id, code: 'spectator' });
        return this.command(conn, seat, m.id, m.seq, m.action);
      case 'lobby':
        if (!seat || seat.index !== this.hostSeat) {
          if (m.op === 'rename' && seat && this.phase === 'lobby') {
            seat.name = sanitizeName(m.name);
            this.persistMeta();
            this.broadcastRoom();
            return;
          }
          return conn.send({ t: 'error', message: 'only the host can change the room' });
        }
        return this.lobby(conn, m);
      case 'emote': {
        if (!seat || this.phase === 'lobby') return;
        let b = this.emoteBuckets.get(seat.index);
        if (!b) {
          b = new TokenBucket(0.5, 3, this.deps.now);
          this.emoteBuckets.set(seat.index, b);
        }
        if (!b.take()) return;
        return this.broadcast({ t: 'emote', seat: seat.index, emote: m.emote as Emote });
      }
      case 'autopilot':
        if (!seat || this.phase !== 'playing') return;
        seat.autopilot = m.on ? 'consent' : 'off';
        this.broadcastRoom();
        this.schedule();
        return;
      case 'resync':
        conn.send({ t: 'room', room: this.view() });
        if (this.state) this.sendState(conn, []);
        return;
      case 'ping':
        conn.send({ t: 'pong', at: m.at });
        return;
      case 'hello':
        return;
    }
  }

  private lobby(conn: Conn, m: Extract<ClientMessage, { t: 'lobby' }>): void {
    if (this.phase !== 'lobby') return conn.send({ t: 'error', message: 'the game has started' });
    switch (m.op) {
      case 'addBot':
        if (this.seats.length >= MAX_SEATS) return conn.send({ t: 'error', message: 'the room is full' });
        this.seats.push({ index: this.seats.length, kind: 'bot', bot: m.level, name: botName(m.level, this.seats.length), conns: new Set(), autopilot: 'off', lastSeen: 0, recentIds: [], agent: null });
        break;
      case 'removeSeat': {
        const s = this.seats[m.index];
        if (!s || s.index === this.hostSeat) return conn.send({ t: 'error', message: 'cannot remove that seat' });
        for (const c of s.conns) {
          c.send({ t: 'error', message: 'you were removed from the room' });
          c.close(4001, 'removed');
        }
        this.seats.splice(m.index, 1);
        this.seats.forEach((x, i) => (x.index = i));
        if (this.hostSeat !== null && this.hostSeat > m.index) this.hostSeat -= 1;
        for (const [c, r] of this.connRole) if (r.seat !== null && r.seat > m.index) this.connRole.set(c, { seat: r.seat - 1 });
        break;
      }
      case 'settings': {
        const next = { ...this.settings, ...m.settings };
        try {
          builtinBoard(next.board);
          ruleProfile(next.rules);
        } catch {
          return conn.send({ t: 'error', message: 'unknown board or rules' });
        }
        this.settings = next;
        break;
      }
      case 'start':
        if (!this.start()) return conn.send({ t: 'error', message: 'need 2 to 6 seats to start' });
        return;
      case 'rename':
        break;
    }
    this.persistMeta();
    this.broadcastRoom();
  }

  addBotSeat(level: BotLevel): void {
    if (this.seats.length >= MAX_SEATS || this.phase !== 'lobby') return;
    this.seats.push({ index: this.seats.length, kind: 'bot', bot: level, name: botName(level, this.seats.length), conns: new Set(), autopilot: 'off', lastSeen: 0, recentIds: [], agent: null });
    this.persistMeta();
  }

  start(): boolean {
    if (this.phase !== 'lobby') return false;
    const rules = ruleProfile(this.settings.rules);
    if (this.seats.length < rules.players.min || this.seats.length > rules.players.max) return false;
    this.ctx = makeContext(builtinBoard(this.settings.board), rules);
    this.seed = randomBytes(16).toString('hex');
    this.salt = randomBytes(16).toString('hex');
    const seatSetup = this.seats.map((s) => ({ name: s.name }));
    this.state = newGame(this.ctx, { seats: seatSetup, seed: this.seed, options: { turnCap: this.settings.turnCap ?? null } });
    this.header = makeHeader(this.ctx, this.id, seatSetup, this.state.options, this.seed, this.salt);
    this.phase = 'playing';
    this.makeAgents();
    this.deps.store.saveSecret(this.id, this.secret());
    this.persistMeta();
    this.broadcastRoom();
    this.broadcastState([]);
    this.schedule();
    return true;
  }

  private makeAgents(): void {
    if (!this.ctx) return;
    for (const s of this.seats) {
      s.agent = this.deps.bots.make(s.kind === 'bot' ? (s.bot ?? 'standard') : 'standard', this.ctx, s.name);
      s.agent.reset?.(s.index, this.seats.length);
    }
  }

  // ------------------------------------------------------------ commands

  private command(conn: Conn, seat: Seat_, id: string, seq: number, a: Action): void {
    if (!this.state || !this.ctx || this.phase !== 'playing') return conn.send({ t: 'reject', id, code: 'notPlaying' });
    if (seat.recentIds.includes(id)) return conn.send({ t: 'reject', id, code: 'duplicate' });
    if (seq !== this.state.seq) return conn.send({ t: 'reject', id, code: 'stale', params: { seq: this.state.seq } });
    const v = validate(this.ctx, this.state, seat.index, a);
    if (v) return conn.send({ t: 'reject', id, code: v.code, ...(v.params ? { params: v.params } : {}) });
    seat.recentIds.push(id);
    if (seat.recentIds.length > 64) seat.recentIds.shift();
    // A human acting takes back their seat from a consent autopilot.
    if (seat.autopilot === 'disconnect') seat.autopilot = 'off';
    this.commit(seat.index, a, []);
    conn.send({ t: 'ack', id, seq: this.state.seq });
  }

  /** Apply a validated command from any source, journal it and broadcast. */
  private commit(seat: Seat, a: Action, extra: GameEvent[]): GameEvent[] {
    const s = this.state!;
    let events: GameEvent[];
    try {
      events = apply(this.ctx!, s, seat, a);
    } catch (e) {
      if (e instanceof RuleError) return [];
      throw e;
    }
    this.commands++;
    const entry: JournalEntry = { n: s.seq, seat, a, h: stateHash(s) };
    this.entries.push(entry);
    this.deps.store.append(this.id, entry);
    if (s.seq % SNAPSHOT_EVERY === 0) this.deps.store.saveSnapshot(this.id, s.seq, makeSnapshot(s));
    for (const ag of this.seats) ag.agent?.notify?.(eventsFor(events, ag.index));
    const all = [...extra, ...events];
    if (isOver(s)) this.finish();
    this.broadcastState(all);
    this.schedule();
    return events;
  }

  private finish(): void {
    this.phase = 'finished';
    this.finishedAt = new Date(this.deps.now()).toISOString();
    this.clear(this.decisionTimer);
    this.clear(this.botTimer);
    this.decisionDeadline = null;
    this.persistMeta();
    this.broadcast({ t: 'over', winner: this.state?.winner ?? null, replay: `/api/replays/${this.id}` });
    this.broadcastRoom();
  }

  // ------------------------------------------------------------ scheduling

  private botControls(seat: Seat_): boolean {
    return seat.kind === 'bot' || seat.autopilot !== 'off';
  }

  /**
   * Decide what happens next: a bot move after the pacing delay, or a timer
   * for the human whose decision it is.
   */
  schedule(): void {
    if (!this.state || this.phase !== 'playing' || isOver(this.state)) return;
    this.clear(this.botTimer);
    this.botTimer = null;
    const pending = decisionSeats(this.state);
    const s = this.state;
    const top = s.stack[s.stack.length - 1];
    const turnStart = top?.k === 'turn' && top.step === 'pre' && !top.rolled && s.turn !== this.polledTurn;
    const pendingOffer = this.pendingBotOffer(s);
    const decider = pending.map((p) => this.seats[p]!).find((x) => this.botControls(x));
    if (turnStart || pendingOffer || decider) {
      this.botTimer = this.timer(() => this.botStep(), this.settings.botDelayMs);
    }
    // Decision timer for a human-controlled pending seat.
    const human = pending.map((p) => this.seats[p]!).find((x) => !this.botControls(x));
    if (human && this.settings.turnSeconds > 0) {
      if (!this.decisionDeadline || this.decisionDeadline.seat !== human.index || this.decisionDeadline.seq !== s.seq) {
        this.clear(this.decisionTimer);
        const at = this.deps.now() + this.settings.turnSeconds * 1000;
        this.decisionDeadline = { seat: human.index, at, seq: s.seq };
        this.decisionTimer = this.timer(() => this.onTimeout(human.index, s.seq), this.settings.turnSeconds * 1000);
      }
    } else {
      this.clear(this.decisionTimer);
      this.decisionDeadline = null;
    }
  }

  private pendingBotOffer(state: GameState) {
    return state.offers.find((offer) =>
      this.botControls(this.seats[offer.to]!) &&
      validate(this.ctx!, state, offer.to, { t: 'respond', offer: offer.id, accept: false }) === null,
    );
  }

  /** One bot step: off-turn polls at turn start, offer answers, then a pending bot decision. */
  private botStep(): void {
    this.botTimer = null;
    const s = this.state;
    if (!s || !this.ctx || isOver(s)) return;
    const top = s.stack[s.stack.length - 1];
    if (top?.k === 'turn' && top.step === 'pre' && !top.rolled && s.turn !== this.polledTurn) {
      this.polledTurn = s.turn;
      for (const seat of this.seats) {
        if (seat.index === s.active || !this.botControls(seat) || s.players[seat.index]!.bankrupt) continue;
        for (let k = 0; k < OFF_TURN_ACTIONS; k++) {
          const a = this.ask(seat);
          if (!a || !isManagement(a) || validate(this.ctx, s, seat.index, a)) break;
          this.commit(seat.index, a, []);
          if (isOver(s)) return;
        }
      }
    }
    const offer = this.pendingBotOffer(s);
    if (offer) {
      const a = this.ask(this.seats[offer.to]!);
      const reply = safeOfferReply(this.ctx, s, offer, a);
      if (!validate(this.ctx, s, offer.to, reply)) {
        this.commit(offer.to, reply, []);
        return;
      }
    }
    const pending = decisionSeats(s).map((p) => this.seats[p]!).find((x) => this.botControls(x));
    if (!pending) {
      this.schedule();
      return;
    }
    let a: Action | null = null;
    for (let k = 0; k < BOT_ACTIONS_PER_DECISION; k++) {
      a = this.ask(pending);
      if (a && isManagement(a) && !validate(this.ctx, s, pending.index, a)) {
        // Management steps are applied without the pacing delay; the deciding
        // command comes on the next tick so humans can follow along.
        this.commit(pending.index, a, []);
        if (isOver(s) || !decisionSeats(s).includes(pending.index)) return;
        continue;
      }
      break;
    }
    if (!a || validate(this.ctx, s, pending.index, a)) a = safeFallback(legalSet(this.ctx, s, pending.index));
    if (a) this.commit(pending.index, a, []);
  }

  private ask(seat: Seat_): Action | null {
    if (!this.state || !this.ctx || !seat.agent) return null;
    try {
      return seat.agent.act({
        ctx: this.ctx,
        obs: observe(this.state, seat.index),
        legal: legalSet(this.ctx, this.state, seat.index),
        seat: seat.index,
        rng: agentRng(`${this.id}:${this.state.seq}`, seat.index, seat.agent.id),
      });
    } catch {
      return null;
    }
  }

  private onTimeout(seatIndex: Seat, seq: number): void {
    this.decisionTimer = null;
    this.decisionDeadline = null;
    const s = this.state;
    if (!s || !this.ctx || s.seq !== seq || isOver(s) || !decisionSeats(s).includes(seatIndex)) return;
    const seat = this.seats[seatIndex]!;
    let a = this.ask(seat);
    if (!a || isManagement(a) || validate(this.ctx, s, seatIndex, a)) a = safeFallback(legalSet(this.ctx, s, seatIndex));
    if (a) this.commit(seatIndex, a, []);
  }

  // ------------------------------------------------------------ views

  view(): RoomView {
    return {
      id: this.id,
      name: this.name,
      phase: this.phase,
      privacy: this.privacy,
      settings: { ...this.settings },
      seats: this.seats.map<SeatView>((s) => ({
        index: s.index,
        kind: s.kind,
        name: s.name,
        ...(s.bot ? { bot: s.bot } : {}),
        connected: s.kind === 'bot' || s.conns.size > 0,
        autopilot: s.autopilot !== 'off',
        isHost: s.index === this.hostSeat,
      })),
      spectators: this.spectators.size,
      commitment: this.header?.commitment ?? null,
      replayAvailable: this.phase === 'finished',
    };
  }

  private timerView(): TimerView | null {
    if (!this.decisionDeadline) return null;
    return { seat: this.decisionDeadline.seat, deadline: this.decisionDeadline.at, seconds: this.settings.turnSeconds };
  }

  private sendState(conn: Conn, events: GameEvent[]): void {
    if (!this.state || !this.ctx) return;
    const role = this.connRole.get(conn);
    const viewer = role?.seat ?? SPECTATOR;
    conn.send({
      t: 'state',
      seq: this.state.seq,
      obs: observe(this.state, viewer),
      events: eventsFor(events, viewer),
      legal: viewer === SPECTATOR ? null : legalSet(this.ctx, this.state, viewer),
      timer: this.timerView(),
    });
  }

  private broadcastState(events: GameEvent[]): void {
    for (const c of this.connRole.keys()) this.sendState(c, events);
  }

  private broadcastRoom(): void {
    const v = this.view();
    for (const c of this.connRole.keys()) c.send({ t: 'room', room: v });
  }

  private broadcast(m: ServerMessage): void {
    for (const c of this.connRole.keys()) c.send(m);
  }

  /** Journal and seed reveal, only after the game is over. */
  replay(): { header: JournalHeader; entries: JournalEntry[]; reveal: { seed: string; salt: string }; board: string; rules: string } | null {
    if (this.phase !== 'finished' || !this.header || !this.seed || !this.salt) return null;
    return { header: this.header, entries: this.entries, reveal: { seed: this.seed, salt: this.salt }, board: this.settings.board, rules: this.settings.rules };
  }

  gameState(): GameState | null {
    return this.state;
  }

  connections(): number {
    return this.connRole.size;
  }

  dispose(): void {
    this.clear(this.botTimer);
    this.clear(this.decisionTimer);
    for (const h of this.graceTimers.values()) this.clear(h);
    this.graceTimers.clear();
  }

  private timer(fn: () => void, ms: number): unknown {
    return this.deps.setTimer ? this.deps.setTimer(fn, ms) : setTimeout(fn, ms);
  }

  private clear(h: unknown): void {
    if (h === null || h === undefined) return;
    if (this.deps.clearTimer) this.deps.clearTimer(h);
    else clearTimeout(h as ReturnType<typeof setTimeout>);
  }
}

function isManagement(a: Action): boolean {
  return a.t === 'build' || a.t === 'sell' || a.t === 'sellGroup' || a.t === 'mortgage' || a.t === 'unmortgage' || a.t === 'propose' || a.t === 'cancelOffer';
}

const BOT_NAMES = ['Ada', 'Brook', 'Cato', 'Dara', 'Ezra', 'Fen'];

function botName(level: BotLevel, i: number): string {
  return `${BOT_NAMES[i % BOT_NAMES.length]} (${level === 'expert' ? 'experimental' : level})`;
}
