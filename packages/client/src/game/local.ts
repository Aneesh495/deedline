// Local pass-and-play: the engine and bots run in the browser. The view
// shows the projection of the human whose decision is pending; when that
// changes to a different person, a handoff screen hides the board until
// the next player confirms, so private offers stay private.

import type { Agent } from '@deedline/agents';
import { DEFAULT_HEURISTIC, HeuristicAgent, SearchAgent, TUNED_HEURISTIC, agentRng, mergeParams, safeFallback, safeOfferReply } from '@deedline/agents';
import type { Action, EngineContext, GameState, Seat } from '@deedline/engine';
import { CLASSIC_2025, HARBOR, apply, decisionSeats, eventsFor, isOver, legalSet, makeContext, newGame, observe, validate } from '@deedline/engine';
import type { Emote } from '@deedline/protocol';
import type { GameSource, GameView, LobbyOp, SendResult } from './source.ts';
import { appendLog } from './source.ts';

export interface LocalSeat {
  name: string;
  bot: 'easy' | 'standard' | 'expert' | null;
}

const STANDARD = mergeParams(TUNED_HEURISTIC, { cashCounters: true });
const EASY = mergeParams(DEFAULT_HEURISTIC, { trade: false, reserveMult: 1.8, buildRoi: 0.006, bidFactor: 0.6 });

function makeBot(level: 'easy' | 'standard' | 'expert', name: string): Agent {
  if (level === 'easy') return new HeuristicAgent(`easy:${name}`, EASY);
  if (level === 'expert') return new SearchAgent(`expert:${name}`, { rollouts: 12, horizonTurns: 8, cashCounters: true });
  return new HeuristicAgent(`standard:${name}`, STANDARD);
}

export class LocalSource implements GameSource {
  private ctx: EngineContext;
  private s: GameState;
  private seats: LocalSeat[];
  private agents: (Agent | null)[];
  private view: GameView;
  private subs = new Set<(v: GameView) => void>();
  private viewer: Seat;
  private confirmed: Seat;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private delay: number;
  private polledTurn = -1;
  private seed: string;

  constructor(seats: LocalSeat[], seed = crypto.getRandomValues(new Uint32Array(2)).join('-'), delay = 500) {
    this.ctx = makeContext(HARBOR, CLASSIC_2025);
    this.seats = seats;
    this.seed = seed;
    this.delay = delay;
    this.s = newGame(this.ctx, { seats: seats.map((x) => ({ name: x.name })), seed });
    this.agents = seats.map((x, i) => {
      if (!x.bot) return null;
      const a = makeBot(x.bot, x.name);
      a.reset?.(i, seats.length);
      return a;
    });
    this.viewer = seats.findIndex((x) => !x.bot);
    if (this.viewer < 0) this.viewer = 0;
    this.confirmed = this.viewer;
    this.view = this.build([]);
    this.tick();
  }

  private humanPending(): Seat | null {
    for (const p of decisionSeats(this.s)) if (!this.seats[p]!.bot) return p;
    for (const o of this.s.offers) if (!this.seats[o.to]!.bot) return o.to;
    return null;
  }

  private build(fresh: GameView['fresh']): GameView {
    const pend = this.humanPending();
    if (pend !== null) this.viewer = pend;
    const handoff = this.viewer !== this.confirmed ? { seat: this.viewer, name: this.seats[this.viewer]!.name } : null;
    return {
      ctx: this.ctx,
      obs: observe(this.s, this.viewer),
      legal: legalSet(this.ctx, this.s, this.viewer),
      seat: this.viewer,
      log: this.view ? appendLog(this.view.log, this.s.seq, eventsFor(fresh, this.viewer)) : [],
      fresh: eventsFor(fresh, this.viewer),
      timer: null,
      room: null,
      role: 'local',
      connection: 'local',
      emotes: this.view?.emotes ?? [],
      handoff,
      replay: null,
    };
  }

  private publish(fresh: GameView['fresh']): void {
    this.view = this.build(fresh);
    for (const fn of this.subs) fn(this.view);
  }

  private commit(seat: Seat, a: Action): boolean {
    if (validate(this.ctx, this.s, seat, a)) return false;
    const ev = apply(this.ctx, this.s, seat, a);
    this.agents.forEach((ag, i) => ag?.notify?.(eventsFor(ev, i)));
    this.publish(ev);
    return true;
  }

  private ask(seat: Seat): Action | null {
    const ag = this.agents[seat];
    if (!ag) return null;
    try {
      return ag.act({ ctx: this.ctx, obs: observe(this.s, seat), legal: legalSet(this.ctx, this.s, seat), seat, rng: agentRng(`${this.seed}:${this.s.seq}`, seat, ag.id) });
    } catch {
      return null;
    }
  }

  private pendingBotOffer() {
    return this.s.offers.find((offer) =>
      this.agents[offer.to] &&
      validate(this.ctx, this.s, offer.to, { t: 'respond', offer: offer.id, accept: false }) === null,
    );
  }

  /** Run bots until a human must act; one bot command per tick for pacing. */
  private tick(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (isOver(this.s)) return;
    const top = this.s.stack[this.s.stack.length - 1];
    const turnStart = top?.k === 'turn' && top.step === 'pre' && !top.rolled && this.s.turn !== this.polledTurn;
    const botOffer = this.pendingBotOffer();
    const botDecider = decisionSeats(this.s).find((p) => this.agents[p]);
    if (!turnStart && !botOffer && botDecider === undefined) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (turnStart) {
        this.polledTurn = this.s.turn;
        for (let seat = 0; seat < this.seats.length; seat++) {
          if (seat === this.s.active || !this.agents[seat] || this.s.players[seat]!.bankrupt) continue;
          for (let k = 0; k < 3; k++) {
            const a = this.ask(seat);
            if (!a || !['build', 'unmortgage', 'propose'].includes(a.t) || !this.commit(seat, a)) break;
          }
        }
      }
      const offer = this.pendingBotOffer();
      if (offer) {
        const a = this.ask(offer.to);
        const reply = safeOfferReply(this.ctx, this.s, offer, a);
        this.commit(offer.to, reply);
        return this.tick();
      }
      const bot = decisionSeats(this.s).find((p) => this.agents[p]);
      if (bot !== undefined) {
        let a = this.ask(bot);
        for (let k = 0; k < 12 && a && ['build', 'sell', 'sellGroup', 'mortgage', 'unmortgage', 'propose'].includes(a.t); k++) {
          if (!this.commit(bot, a)) break;
          if (!decisionSeats(this.s).includes(bot)) return this.tick();
          a = this.ask(bot);
        }
        if (!a || validate(this.ctx, this.s, bot, a)) a = safeFallback(legalSet(this.ctx, this.s, bot));
        if (a) this.commit(bot, a);
      }
      this.tick();
    }, this.delay);
  }

  subscribe(fn: (v: GameView) => void): () => void {
    this.subs.add(fn);
    fn(this.view);
    return () => this.subs.delete(fn);
  }

  current(): GameView {
    return this.view;
  }

  async send(a: Action): Promise<SendResult> {
    const v = validate(this.ctx, this.s, this.viewer, a);
    if (v) return { ok: false, code: v.code, ...(v.params ? { params: v.params } : {}) };
    this.commit(this.viewer, a);
    this.tick();
    return { ok: true };
  }

  lobby(_op: LobbyOp): void {}

  emote(e: Emote): void {
    const now = Date.now();
    this.view = { ...this.view, emotes: [...this.view.emotes.filter((x) => now - x.at < 4000), { seat: this.viewer, emote: e, at: now }] };
    for (const fn of this.subs) fn(this.view);
  }

  autopilot(_on: boolean): void {}

  confirmHandoff(): void {
    this.confirmed = this.viewer;
    this.publish([]);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
  }

  /** Full state, for the after-game local replay. */
  journal(): { seed: string; seats: LocalSeat[] } {
    return { seed: this.seed, seats: this.seats };
  }
}
