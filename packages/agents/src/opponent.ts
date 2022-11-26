// Opponent model built from public behavior.
//
// For auctions it tracks, per opponent, the price they ended up paying
// relative to the list price, and the highest bid they placed relative to
// list price, as exponentially weighted means with a count. For trades it
// keeps an estimate of the smallest gain (measured by our own valuation of
// their side) that the opponent has accepted, raised when they decline an
// offer we thought was good for them. Estimates start from a prior and move
// with evidence; they are uncertain and are used only to shade bids and size
// offers, never as certainties.

import type { EngineContext, GameEvent, Seat } from '@deedline/engine';
import { propertyDef } from '@deedline/engine';

export interface OpponentStats {
  bidRatio: number;
  bidObs: number;
  acceptGain: number;
  acceptObs: number;
  declines: number;
  accepts: number;
}

export class OpponentModel {
  private readonly stats: OpponentStats[];
  private readonly ctx: EngineContext;
  private readonly prior: OpponentStats;
  private auctionHigh = new Map<Seat, number>();
  private auctionSpace = -1;
  /** Our pending offers: offer id -> (recipient, our estimate of their gain). */
  private readonly sent = new Map<number, { to: Seat; theirGain: number }>();

  /**
   * `acceptPrior` is in the caller's gain unit: money for valuation-based
   * agents, win probability for value-network agents.
   */
  constructor(ctx: EngineContext, players: number, acceptPrior = 40) {
    this.ctx = ctx;
    this.prior = { bidRatio: 1.0, bidObs: 0, acceptGain: acceptPrior, acceptObs: 0, declines: 0, accepts: 0 };
    this.stats = Array.from({ length: players }, () => ({ ...this.prior }));
  }

  get(seat: Seat): OpponentStats {
    return this.stats[seat] ?? this.prior;
  }

  recordSent(id: number, to: Seat, theirGain: number): void {
    this.sent.set(id, { to, theirGain });
    if (this.sent.size > 64) this.sent.delete(this.sent.keys().next().value!);
  }

  /** Predicted highest price the opponent would pay for a deed, from list price. */
  predictedMaxBid(seat: Seat, listPrice: number): number {
    const st = this.get(seat);
    // Shrink toward 1.0 when evidence is thin.
    const w = st.bidObs / (st.bidObs + 3);
    return listPrice * (w * st.bidRatio + (1 - w) * 1.0);
  }

  observe(events: GameEvent[]): void {
    for (const ev of events) {
      if (ev.e === 'auctionStart') {
        this.auctionHigh = new Map();
        this.auctionSpace = ev.item.kind === 'deed' ? ev.item.space : -1;
      } else if (ev.e === 'bid') {
        this.auctionHigh.set(ev.seat, Math.max(this.auctionHigh.get(ev.seat) ?? 0, ev.amount));
      } else if (ev.e === 'auctionEnd' && this.auctionSpace >= 0) {
        const price = propertyDef(this.ctx.b, this.auctionSpace).price;
        for (const [seat, hi] of this.auctionHigh) {
          const st = this.stats[seat];
          if (!st) continue;
          const ratio = Math.min(3, hi / price);
          st.bidObs += 1;
          st.bidRatio += (ratio - st.bidRatio) / Math.min(st.bidObs, 10);
        }
        this.auctionSpace = -1;
      } else if (ev.e === 'offerClosed') {
        const mine = this.sent.get(ev.id);
        if (!mine) continue;
        this.sent.delete(ev.id);
        const st = this.stats[mine.to];
        if (!st) continue;
        if (ev.result === 'accepted') {
          st.accepts += 1;
          st.acceptObs += 1;
          st.acceptGain += (Math.min(st.acceptGain, mine.theirGain) - st.acceptGain) / Math.min(st.acceptObs, 8);
        } else if (ev.result === 'declined' || ev.result === 'expired') {
          // An ignored offer is weaker evidence than an explicit refusal.
          const w = ev.result === 'declined' ? 1 : 0.5;
          st.declines += 1;
          st.acceptObs += 1;
          const target = Math.max(st.acceptGain, mine.theirGain * 1.25 + this.prior.acceptGain * 0.25);
          st.acceptGain += (w * (target - st.acceptGain)) / Math.min(st.acceptObs, 8);
        }
      }
    }
  }
}
