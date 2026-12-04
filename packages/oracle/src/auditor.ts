// Event-stream auditor.
//
// The auditor never reads engine state while it follows a game. It rebuilds
// cash, bank totals, deed ownership, mortgages, building levels, positions,
// jail status and held cards purely from the public event stream plus the
// rules of settlement, recomputes every rent charge from its own copy of the
// board, and can then be compared against the engine's state. A mismatch
// means either the engine or its event stream is wrong.

import type { BoardConfig, GameEvent, GameState, RuleProfile, Seat } from '@deedline/engine';
import { type OracleBoard, isDeed, tables } from './tables.ts';

const BANK = -1;

interface Deed {
  owner: number;
  mortgaged: boolean;
  level: number;
}

export interface AuditReport {
  steps: number;
  rentChecks: number;
  transfers: number;
  problems: string[];
}

export class LedgerAuditor {
  readonly t: OracleBoard;
  cash: number[];
  pos: number[];
  jailed: boolean[];
  bankrupt: boolean[];
  cards: string[][];
  deeds: Map<number, Deed>;
  paidOut = 0;
  received = 0;
  steps = 0;
  rentChecks = 0;
  transfers = 0;
  problems: string[] = [];
  private pendingRent = new Map<Seat, number>();

  constructor(board: BoardConfig, rules: RuleProfile, seats: number) {
    this.t = tables(board, rules);
    this.cash = Array.from({ length: seats }, () => rules.startingCash);
    this.pos = Array.from({ length: seats }, () => 0);
    this.jailed = Array.from({ length: seats }, () => false);
    this.bankrupt = Array.from({ length: seats }, () => false);
    this.cards = Array.from({ length: seats }, () => []);
    this.deeds = new Map();
    for (let i = 0; i < this.t.n; i++) if (isDeed(this.t, i)) this.deeds.set(i, { owner: BANK, mortgaged: false, level: 0 });
  }

  private flag(msg: string): void {
    if (this.problems.length < 200) this.problems.push(`step ${this.steps}: ${msg}`);
  }

  private deed(i: number): Deed {
    const d = this.deeds.get(i);
    if (!d) throw new Error(`audit: space ${i} is not a deed`);
    return d;
  }

  /** Independent rent from the auditor's own view of the board. */
  expectedRent(space: number, dice: number, mod: 'none' | 'transitDouble' | 'utilityTen'): number {
    const t = this.t;
    const d = this.deed(space);
    if (d.owner === BANK || d.mortgaged) return 0;
    const sp = t.cfg.spaces[space]!;
    if (sp.kind === 'street') {
      if (d.level > 0) return sp.rents[d.level]!;
      const whole = (t.members[sp.group] ?? []).every((i) => this.deed(i).owner === d.owner);
      return sp.rents[0] * (whole ? t.rules.rent.fullSetMultiplier : 1);
    }
    if (sp.kind === 'transit') {
      const count = t.transitList.filter((i) => this.deed(i).owner === d.owner).length;
      const base = sp.rents[count - 1]!;
      return mod === 'transitDouble' ? base * t.rules.rent.transitCardMultiplier : base;
    }
    if (sp.kind === 'utility') {
      const count = t.utilityList.filter((i) => this.deed(i).owner === d.owner).length;
      const mult = mod === 'utilityTen' ? t.rules.rent.utilityCardMultiplier : sp.multipliers[count - 1]!;
      return mult * dice;
    }
    return 0;
  }

  /** Consume the events produced by one command. */
  step(events: GameEvent[]): void {
    this.steps++;
    let dice = 0;
    let mod: 'none' | 'transitDouble' | 'utilityTen' = 'none';
    let movedThisStep = new Set<Seat>();
    for (const e of events) {
      switch (e.e) {
        case 'dice':
          dice = e.d[0] + e.d[1];
          if (e.purpose === 'move' || e.purpose === 'jail') mod = 'none';
          break;
        case 'card': {
          const eff = this.t.cfg.decks[e.deck].cards.find((c) => c.id === e.card)!.effect;
          mod = eff.type === 'advanceToNearest' ? (eff.kind === 'transit' ? 'transitDouble' : 'utilityTen') : 'none';
          if (eff.type === 'advanceToNearest' || eff.type === 'advanceTo' || eff.type === 'moveBack') dice = 0;
          if (this.t.keepable[e.card]) this.cards[e.seat]!.push(e.card);
          break;
        }
        case 'cardReturned':
          for (const hand of this.cards) {
            const k = hand.indexOf(e.card);
            if (k >= 0) hand.splice(k, 1);
          }
          break;
        case 'move':
          this.pos[e.seat] = e.to;
          movedThisStep.add(e.seat);
          break;
        case 'jail':
          this.jailed[e.seat] = true;
          break;
        case 'jailFree':
          this.jailed[e.seat] = false;
          break;
        case 'transfer': {
          this.transfers++;
          if (e.reason === 'rent' && e.from !== BANK) this.checkRent(e.from, e.amount, dice, mod, movedThisStep.has(e.from));
          if (e.from === BANK) this.paidOut += e.amount;
          else this.cash[e.from]! -= e.amount;
          if (e.to === BANK) this.received += e.amount;
          else this.cash[e.to]! += e.amount;
          if (e.from !== BANK && this.cash[e.from]! < 0) this.flag(`seat ${e.from} cash went negative`);
          break;
        }
        case 'debt':
          if (e.reason === 'rent') {
            this.checkRent(e.seat, e.amount, dice, mod, movedThisStep.has(e.seat));
            this.pendingRent.set(e.seat, e.amount);
          }
          break;
        case 'buy':
          this.claim(e.space, e.seat, 'buy');
          if (e.price !== this.t.price[e.space]) this.flag(`purchase of ${e.space} at ${e.price} != list ${this.t.price[e.space]}`);
          break;
        case 'auctionEnd':
          if (e.item.kind === 'deed' && e.winner !== BANK) this.claim(e.item.space, e.winner, 'auction');
          break;
        case 'build':
          this.deed(e.space).level = e.level;
          break;
        case 'sell':
          this.deed(e.space).level = e.level;
          break;
        case 'mortgage':
          this.deed(e.space).mortgaged = true;
          if (e.amount !== this.t.mortgageValue[e.space]) this.flag(`mortgage amount ${e.amount} for ${e.space}`);
          break;
        case 'unmortgage':
          this.deed(e.space).mortgaged = false;
          if (e.amount !== this.t.liftCost[e.space]) this.flag(`unmortgage amount ${e.amount} for ${e.space}`);
          break;
        case 'trade':
          for (const i of e.give.spaces) this.moveDeed(i, e.from, e.to);
          for (const i of e.take.spaces) this.moveDeed(i, e.to, e.from);
          for (const c of e.give.cards) this.moveCard(c, e.from, e.to);
          for (const c of e.take.cards) this.moveCard(c, e.to, e.from);
          break;
        case 'bankrupt':
          this.settleBankruptcy(e.seat, e.creditor);
          break;
        default:
          break;
      }
    }
    movedThisStep = new Set();
  }

  private checkRent(payer: Seat, amount: number, dice: number, mod: 'none' | 'transitDouble' | 'utilityTen', landedNow: boolean): void {
    if (!landedNow) {
      // Deferred payment of a rent debt opened earlier.
      const owed = this.pendingRent.get(payer);
      if (owed !== undefined && owed !== amount) this.flag(`rent debt paid ${amount} != owed ${owed}`);
      this.pendingRent.delete(payer);
      return;
    }
    const space = this.pos[payer]!;
    const want = this.expectedRent(space, dice, mod);
    this.rentChecks++;
    if (want !== amount) this.flag(`rent on ${space} charged ${amount}, expected ${want} (dice ${dice}, ${mod})`);
  }

  private claim(space: number, seat: Seat, how: string): void {
    const d = this.deed(space);
    if (d.owner !== BANK) this.flag(`${how} of ${space} which is owned by ${d.owner}`);
    d.owner = seat;
  }

  private moveDeed(space: number, from: Seat, to: Seat): void {
    const d = this.deed(space);
    if (d.owner !== from) this.flag(`trade moves ${space} from ${from} but owner is ${d.owner}`);
    if (d.level > 0) this.flag(`trade moves built street ${space}`);
    d.owner = to;
  }

  private moveCard(card: string, from: Seat, to: Seat): void {
    const k = this.cards[from]!.indexOf(card);
    if (k < 0) this.flag(`trade moves card ${card} not held by ${from}`);
    else this.cards[from]!.splice(k, 1);
    this.cards[to]!.push(card);
  }

  private settleBankruptcy(seat: Seat, creditor: number): void {
    // Liquidation sales, mortgages and cash movements arrive as their own
    // events; here only the transfer of title and cards is applied.
    for (const [, d] of this.deeds) {
      if (d.owner !== seat) continue;
      if (creditor === BANK) {
        d.owner = BANK;
        d.mortgaged = false;
        d.level = 0;
      } else {
        d.owner = creditor;
      }
    }
    if (creditor !== BANK) this.cards[creditor]!.push(...this.cards[seat]!);
    this.cards[seat] = [];
    this.bankrupt[seat] = true;
    this.jailed[seat] = false;
  }

  /** Compare the reconstruction with an engine state. Returns mismatch descriptions. */
  compare(s: GameState): string[] {
    const out: string[] = [];
    s.players.forEach((p, i) => {
      if (p.cash !== this.cash[i]) out.push(`seat ${i} cash engine ${p.cash} audit ${this.cash[i]}`);
      if (p.pos !== this.pos[i]) out.push(`seat ${i} position engine ${p.pos} audit ${this.pos[i]}`);
      if (p.inJail !== this.jailed[i]) out.push(`seat ${i} jail engine ${p.inJail} audit ${this.jailed[i]}`);
      if (p.bankrupt !== this.bankrupt[i]) out.push(`seat ${i} bankrupt engine ${p.bankrupt} audit ${this.bankrupt[i]}`);
      const a = [...p.cards].sort().join(',');
      const b = [...this.cards[i]!].sort().join(',');
      if (a !== b) out.push(`seat ${i} cards engine [${a}] audit [${b}]`);
    });
    if (s.bank.paidOut !== this.paidOut) out.push(`bank paid out engine ${s.bank.paidOut} audit ${this.paidOut}`);
    if (s.bank.received !== this.received) out.push(`bank received engine ${s.bank.received} audit ${this.received}`);
    let houses = 0;
    let hotels = 0;
    for (const [i, d] of this.deeds) {
      const pr = s.props[i]!;
      if (pr.owner !== d.owner || pr.mortgaged !== d.mortgaged || pr.level !== d.level) {
        out.push(`deed ${i} engine ${JSON.stringify(pr)} audit ${JSON.stringify(d)}`);
      }
      if (d.level === 5) hotels++;
      else houses += d.level;
    }
    if (this.t.rules.stock.houses - houses !== s.bank.houses) out.push(`bank houses engine ${s.bank.houses} audit ${this.t.rules.stock.houses - houses}`);
    if (this.t.rules.stock.hotels - hotels !== s.bank.hotels) out.push(`bank hotels engine ${s.bank.hotels} audit ${this.t.rules.stock.hotels - hotels}`);
    return [...this.problems, ...out];
  }

  report(): AuditReport {
    return { steps: this.steps, rentChecks: this.rentChecks, transfers: this.transfers, problems: this.problems.slice() };
  }
}
