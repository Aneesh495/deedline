// Side panels: players, game log, decision timer, emotes and toasts.

import { useEffect, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import type { EngineContext, GameEvent, Observation, Seat } from '@deedline/engine';
import { EMOTES } from '@deedline/protocol';
import type { Emote, RoomView, TimerView } from '@deedline/protocol';
import { money, t } from '../i18n/index.ts';
import { describe, seatName } from '../game/explain.ts';
import type { LoggedEvent } from '../game/source.ts';
import { SEAT_COLORS } from './Board.tsx';

const EMOTE_TEXT: Record<Emote, string> = { wave: '👋', nice: '👍', oops: '😬', think: '🤔', cheer: '🎉', sigh: '😮‍💨' };

export function Players({ ctx, obs, seat, room, emotes }: { ctx: EngineContext; obs: Observation; seat: Seat | null; room: RoomView | null; emotes: { seat: Seat; emote: Emote; at: number }[] }): ReactElement {
  const now = Date.now();
  return (
    <section className="players" aria-label={t('panel.players')}>
      <h2 className="sr-only">{t('panel.players')}</h2>
      <ul>
        {obs.players.map((p) => {
          const rv = room?.seats[p.seat];
          const deeds = ctx.b.properties.filter((i) => obs.props[i]!.owner === p.seat);
          const sets = ctx.b.groupIds.filter((g) => ctx.b.groupStreets.get(g)!.every((j) => obs.props[j]!.owner === p.seat));
          const em = emotes.filter((e) => e.seat === p.seat && now - e.at < 4000).pop();
          return (
            <li key={p.seat} className={`player${obs.active === p.seat ? ' active' : ''}${p.bankrupt ? ' out' : ''}${seat === p.seat ? ' me' : ''}`}>
              <span className="dot" style={{ background: SEAT_COLORS[p.seat % SEAT_COLORS.length] }} />
              <span className="pname">
                {seatName(obs, p.seat)}
                {seat === p.seat && <em> ({t('lobby.you')})</em>}
                {rv?.kind === 'bot' && <em> · {t('panel.bot')}</em>}
                {rv?.autopilot && <em> · {t('panel.autopilot')}</em>}
                {rv && !rv.connected && <em> · {t('panel.offline')}</em>}
              </span>
              <span className="cash">{p.bankrupt ? t('panel.bankrupt') : money(p.cash, ctx.b.config.currency.symbol)}</span>
              <span className="meta">
                {deeds.length} deeds{sets.length ? ` · ${sets.length} set${sets.length > 1 ? 's' : ''}` : ''}
                {p.inJail ? ` · ${t('panel.jail')}` : ''}
                {p.cards.length ? ` · ${t('panel.cards', { count: p.cards.length })}` : ''}
              </span>
              {em && <span className="emote-bubble" aria-live="polite">{EMOTE_TEXT[em.emote]}</span>}
            </li>
          );
        })}
      </ul>
      <p className="bank">{t('panel.bank', { houses: obs.bank.houses, hotels: obs.bank.hotels })}</p>
      <p className="bank">{t('panel.decks', { fortune: obs.decks.fortune.unseen, commons: obs.decks.commons.unseen })}</p>
    </section>
  );
}

export function GameLog({ ctx, obs, log }: { ctx: EngineContext; obs: Observation; log: LoggedEvent[] }): ReactElement {
  const ref = useRef<HTMLOListElement>(null);
  useEffect(() => {
    ref.current?.scrollTo({ top: ref.current.scrollHeight });
  }, [log.length]);
  const lines = log.map((x, i) => ({ k: i, text: describe(ctx, obs, x.ev) })).filter((x) => x.text);
  return (
    <section className="log" aria-label={t('panel.log')}>
      <h2>{t('panel.log')}</h2>
      <ol ref={ref} aria-live="polite" aria-relevant="additions">
        {lines.slice(-120).map((l) => (
          <li key={l.k}>{l.text}</li>
        ))}
      </ol>
    </section>
  );
}

export function Timer({ timer, seat }: { timer: TimerView | null; seat: Seat | null }): ReactElement | null {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!timer) return;
    const h = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(h);
  }, [timer]);
  if (!timer) return null;
  const left = Math.max(0, Math.ceil((timer.deadline - now) / 1000));
  const frac = Math.max(0, Math.min(1, left / timer.seconds));
  return (
    <div className={`timer${timer.seat === seat ? ' mine' : ''}${left <= 10 ? ' low' : ''}`} role="timer" aria-label={t('timer.left', { seconds: left })} title={t('timer.auto')}>
      <span className="bar" style={{ width: `${frac * 100}%` }} />
      <span className="label">{t('timer.left', { seconds: left })}</span>
    </div>
  );
}

export function EmoteBar({ send }: { send: (e: Emote) => void }): ReactElement {
  return (
    <div className="emotes" role="group" aria-label="Emotes">
      {EMOTES.map((e) => (
        <button key={e} type="button" onClick={() => send(e)} aria-label={e}>
          {EMOTE_TEXT[e]}
        </button>
      ))}
    </div>
  );
}

/** Brief notices for events that concern the viewer: rent, cards, purchases. */
export function useToasts(ctx: EngineContext, obs: Observation | null, fresh: GameEvent[], seat: Seat | null): string[] {
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  const next = useRef(1);
  useEffect(() => {
    if (!obs || !fresh.length) return;
    const add: { id: number; text: string }[] = [];
    for (const ev of fresh) {
      const relevant =
        (ev.e === 'transfer' && (ev.from === seat || ev.to === seat) && ev.reason === 'rent') ||
        (ev.e === 'card' && ev.seat === seat) ||
        ev.e === 'trade' ||
        ev.e === 'bankrupt' ||
        ev.e === 'gameOver' ||
        (ev.e === 'auctionEnd' && ev.winner !== -1) ||
        (ev.e === 'offer' && ev.to === seat) ||
        (ev.e === 'jail' && ev.seat === seat);
      if (!relevant) continue;
      const text = describe(ctx, obs, ev);
      if (text) add.push({ id: next.current++, text });
    }
    if (!add.length) return;
    setToasts((x) => [...x, ...add].slice(-4));
    const ids = add.map((a) => a.id);
    const h = setTimeout(() => setToasts((x) => x.filter((y) => !ids.includes(y.id))), 4500);
    return () => clearTimeout(h);
  }, [fresh]);
  return toasts.map((x) => x.text);
}

export function Toasts({ items }: { items: string[] }): ReactElement {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {items.map((x, i) => (
        <div key={`${i}-${x}`} className="toast">
          {x}
        </div>
      ))}
    </div>
  );
}
