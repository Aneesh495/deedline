// The in-game screen. Composition, keyboard shortcuts, sounds and dialogs.

import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import type { Action, TradeOffer } from '@deedline/engine';
import { t } from '../i18n/index.ts';
import { reasonText } from '../game/explain.ts';
import type { GameSource, GameView } from '../game/source.ts';
import type { Prefs } from '../prefs.ts';
import { play } from '../prefs.ts';
import { Board } from './Board.tsx';
import { Dice } from './Dice.tsx';
import type { PanelProps } from './DecisionPanel.tsx';
import { DecisionPanel } from './DecisionPanel.tsx';
import { DeedCard, DeedsPanel } from './Deeds.tsx';
import { EmoteBar, GameLog, Players, Timer, Toasts, useToasts } from './Panels.tsx';
import { OfferInbox, TradeBuilder } from './Trade.tsx';

type Sheet = { kind: 'deeds' } | { kind: 'trade'; counter?: TradeOffer } | { kind: 'help' } | null;

export function GameScreen({ view, source, prefs }: { view: GameView; source: GameSource; prefs: Prefs }): ReactElement {
  const { ctx, obs, legal, seat } = view;
  const [selected, setSelected] = useState<number | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState<string | null>(null);
  const [rollKey, setRollKey] = useState(0);
  const [landed, setLanded] = useState<number | null>(null);
  const [showLog, setShowLog] = useState(true);
  const toasts = useToasts(ctx, obs, view.fresh, seat);

  // Sounds, dice animation and landing highlight from the latest events.
  useEffect(() => {
    for (const ev of view.fresh) {
      if (ev.e === 'dice' || ev.e === 'orderRoll') {
        setRollKey((k) => k + 1);
        play('dice', prefs.sound);
      } else if (ev.e === 'move') setLanded(ev.to);
      else if (ev.e === 'buy' || (ev.e === 'transfer' && ev.to === seat && ev.reason === 'rent')) play('coin', prefs.sound);
      else if (ev.e === 'build') play('build', prefs.sound);
      else if (ev.e === 'bankrupt' || (ev.e === 'debt' && ev.seat === seat)) play('bad', prefs.sound);
      else if (ev.e === 'auctionEnd') play('gavel', prefs.sound);
      else if (ev.e === 'turn' && ev.seat === seat) play('turn', prefs.sound);
    }
  }, [view.fresh]);

  const act = (a: Action) => {
    setError(null);
    void source.send(a).then((r) => {
      if (!r.ok && r.code !== 'stale') setError(reasonText(r.code ?? 'unknownAction', r.params));
    });
  };

  const props: PanelProps | null = useMemo(
    () => (obs ? { ctx, obs, legal, seat, act, openDeeds: () => setSheet({ kind: 'deeds' }), openTrade: () => setSheet({ kind: 'trade' }) } : null),
    [ctx, obs, legal, seat],
  );

  // Keyboard shortcuts. Only fire when focus is not in a text field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'Escape') {
        setSheet(null);
        setSelected(null);
        return;
      }
      if (e.key === '?') return setSheet({ kind: 'help' });
      if (e.key === 'm' || e.key === 'M') return setSheet({ kind: 'deeds' });
      if ((e.key === 't' || e.key === 'T') && legal?.canPropose) return setSheet({ kind: 'trade' });
      if (e.key === 'l' || e.key === 'L') return setShowLog((x) => !x);
      const hot = document.querySelector<HTMLButtonElement>(`button[data-hotkey="${e.key.toUpperCase()}"]:not(:disabled)`);
      if (hot) {
        e.preventDefault();
        hot.click();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [legal]);

  if (!obs || !props) return <div className="loading">{t('conn.reconnecting')}</div>;

  if (view.handoff) {
    return (
      <div className="handoff" role="dialog" aria-modal="true">
        <h2>{t('handoff.title', { name: view.handoff.name })}</h2>
        <button type="button" className="primary" autoFocus onClick={() => source.confirmHandoff()}>
          {t('handoff.go', { name: view.handoff.name })}
        </button>
      </div>
    );
  }

  const over = obs.status === 'finished' || obs.status === 'capped';
  return (
    <div className="game">
      {view.connection === 'reconnecting' && <div className="banner warn">{t('conn.reconnecting')}</div>}
      <div className="game-main">
        <Board ctx={ctx} obs={obs} selected={selected} onSelect={setSelected} highlight={landed} lowMotion={prefs.lowMotion}>
          <div className="center-stack">
            <h1 className="brand">{t('app.title')}</h1>
            <Dice d={obs.lastDice} rollKey={rollKey} lowMotion={prefs.lowMotion} />
            <Timer timer={view.timer} seat={seat} />
            {view.role === 'spectator' ? <p className="spectating">Spectating</p> : <DecisionPanel {...props} />}
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {view.role !== 'spectator' && <OfferInbox props={props} onCounter={(o) => setSheet({ kind: 'trade', counter: o })} />}
            {over && view.replay && (
              <a className="button primary" href={view.replay}>
                {t('replay.title')}
              </a>
            )}
          </div>
        </Board>
      </div>
      <aside className="side">
        <Players ctx={ctx} obs={obs} seat={seat} room={view.room} emotes={view.emotes} />
        {view.role === 'player' && view.room && view.room.phase === 'playing' && (
          <div className="row">
            <button type="button" onClick={() => source.autopilot(!view.room!.seats[seat ?? 0]?.autopilot)}>
              {view.room.seats[seat ?? 0]?.autopilot ? t('act.autopilotOff') : t('act.autopilot')}
            </button>
          </div>
        )}
        {view.role !== 'spectator' && <EmoteBar send={(e) => source.emote(e)} />}
        {showLog && <GameLog ctx={ctx} obs={obs} log={view.log} />}
        <button type="button" className="linkish" onClick={() => setSheet({ kind: 'help' })}>
          {t('help.title')} <kbd>?</kbd>
        </button>
      </aside>
      {selected !== null && (
        <div className="overlay" onClick={() => setSelected(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            <DeedCard ctx={ctx} obs={obs} space={selected} onClose={() => setSelected(null)} props={view.role === 'spectator' ? null : props} />
          </div>
        </div>
      )}
      {sheet && (
        <div className="overlay" onClick={() => setSheet(null)}>
          <div onClick={(e) => e.stopPropagation()}>
            {sheet.kind === 'deeds' && <DeedsPanel props={props} onClose={() => setSheet(null)} />}
            {sheet.kind === 'trade' && <TradeBuilder props={props} onClose={() => setSheet(null)} {...(sheet.counter ? { counter: sheet.counter } : {})} />}
            {sheet.kind === 'help' && (
              <div className="sheet" role="dialog" aria-label={t('help.title')}>
                <div className="sheet-head">
                  <h2>{t('help.title')}</h2>
                  <button type="button" onClick={() => setSheet(null)} aria-label={t('common.close')}>
                    ×
                  </button>
                </div>
                <p>{t('help.keys')}</p>
                <ul>
                  {(['home.how.1', 'home.how.2', 'home.how.3', 'home.how.4', 'home.how.5'] as const).map((k) => (
                    <li key={k}>{t(k)}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}
      <Toasts items={toasts} />
    </div>
  );
}
