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
import { DecisionPanel, auctionKey } from './DecisionPanel.tsx';
import { DeedCard, DeedsPanel } from './Deeds.tsx';
import { EmoteBar, GameLog, Players, Timer, Toasts, useToasts } from './Panels.tsx';
import { OfferInbox, TradeBuilder } from './Trade.tsx';

type Sheet = { kind: 'deeds' } | { kind: 'trade'; counter?: TradeOffer } | { kind: 'help' } | null;

/** True on narrow screens, following the same breakpoint as the stylesheet. */
function useNarrow(): boolean {
  const query = '(max-width: 900px)';
  const [narrow, setNarrow] = useState(() => typeof matchMedia === 'function' && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const mq = matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return narrow;
}

/** Leaving is a resignation: it counts as bankruptcy, so it asks twice. */
function LeaveButton({ act }: { act: (a: Action) => void }): ReactElement {
  const [sure, setSure] = useState(false);
  if (!sure) {
    return (
      <button type="button" className="linkish" onClick={() => setSure(true)}>
        {t('act.resign')}
      </button>
    );
  }
  return (
    <div className="row confirm">
      <span>{t('act.resignConfirm')}</span>
      <button type="button" onClick={() => act({ t: 'resign' })}>
        {t('act.resign')}
      </button>
      <button type="button" onClick={() => setSure(false)}>
        {t('common.cancel')}
      </button>
    </div>
  );
}

export function GameScreen({ view, source, prefs }: { view: GameView; source: GameSource; prefs: Prefs }): ReactElement {
  const { ctx, obs, legal, seat } = view;
  const [selected, setSelected] = useState<number | null>(null);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [error, setError] = useState<string | null>(null);
  const [rollKey, setRollKey] = useState(0);
  const [landed, setLanded] = useState<number | null>(null);
  const [showLog, setShowLog] = useState(true);
  const toasts = useToasts(ctx, obs, view.fresh, seat);
  const narrow = useNarrow();
  const [autoPass, setAutoPass] = useState<string | null>(null);

  // A standing "pass this auction" instruction answers each new bid with a
  // pass, the same command the player would click, until the auction ends.
  useEffect(() => {
    if (!obs || !legal || autoPass === null) return;
    const key = auctionKey(obs);
    if (key !== autoPass) {
      if (key === null) setAutoPass(null);
      return;
    }
    if (legal.mustAct && legal.simple.some((a) => a.t === 'pass')) void source.send({ t: 'pass' });
  }, [obs?.seq, autoPass]);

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

  // When a new mandatory decision appears, move keyboard focus to its main
  // button unless the player is typing or has a dialog open. Iteration 3:
  // keyboard users needed about 41 Tab presses (past all 40 board spaces).
  const frameKey = obs ? `${obs.stack[obs.stack.length - 1]?.k ?? ''}:${legal?.mustAct ? 1 : 0}:${obs.turn}` : '';
  useEffect(() => {
    if (!legal?.mustAct || sheet || selected !== null) return;
    const active = document.activeElement as HTMLElement | null;
    if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) return;
    requestAnimationFrame(() => {
      const target = document.querySelector<HTMLButtonElement>('#decision .decision button.primary:not(:disabled)') ?? document.querySelector<HTMLButtonElement>('#decision .decision button:not(:disabled)');
      target?.focus({ preventScroll: true });
    });
  }, [frameKey]);

  // Expose the rendered state sequence so automated tests can wait for the
  // screen to catch up with the server before they look or click.
  useEffect(() => {
    if (obs) document.body.dataset.seq = String(obs.seq);
  }, [obs?.seq]);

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
  const mandatory = !!legal?.mustAct && !over;
  const controls = (
    <>
      <Timer timer={view.timer} seat={seat} />
      {view.role === 'spectator' ? (
        <p className="spectating">Spectating</p>
      ) : (
        <div className="decision-wrap" id="decision" tabIndex={-1} data-mandatory={mandatory ? 'true' : 'false'}>
          {mandatory && <p className="badge">{t('decide.yours')}</p>}
          <DecisionPanel {...props} autoPass={autoPass} setAutoPass={setAutoPass} />
        </div>
      )}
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
    </>
  );
  return (
    <div className={`game${narrow ? ' narrow' : ''}`}>
      <a className="skip" href="#decision" onClick={(e) => { e.preventDefault(); document.querySelector<HTMLElement>('#decision .decision button:not(:disabled)')?.focus(); }}>
        {t('decide.skip')}
      </a>
      {view.connection === 'reconnecting' && <div className="banner warn">{t('conn.reconnecting')}</div>}
      <div className="game-main">
        <Board ctx={ctx} obs={obs} selected={selected} onSelect={setSelected} highlight={landed} lowMotion={prefs.lowMotion}>
          <div className="center-stack">
            <h1 className="brand">{t('app.title')}</h1>
            <Dice d={obs.lastDice} rollKey={rollKey} lowMotion={prefs.lowMotion} />
            {!narrow && controls}
          </div>
        </Board>
        {/* On phones the board center is too small for decisions; they sit right under the board. */}
        {narrow && <div className="center-stack below">{controls}</div>}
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
        {view.role !== 'spectator' && !over && seat !== null && !obs.players[seat]?.bankrupt && <LeaveButton act={act} />}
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
