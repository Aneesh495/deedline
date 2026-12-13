// After-game replay. The journal and the revealed seed are fetched, the seed
// commitment is checked, and the engine re-executes every command locally,
// so each step shown is recomputed rather than trusted.

import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import { SPECTATOR, observe } from '@deedline/engine';
import { t } from '../i18n/index.ts';
import { describe } from '../game/explain.ts';
import type { ReplayData } from '../game/replay.ts';
import { prepareReplay } from '../game/replay.ts';
import { getReplay } from '../net/api.ts';
import type { Prefs } from '../prefs.ts';
import { Board } from './Board.tsx';
import { Dice } from './Dice.tsx';
import { Players } from './Panels.tsx';

export function Replay({ room, prefs, startStep = 0 }: { room: string; prefs: Prefs; startStep?: number }): ReactElement {
  const [data, setData] = useState<ReplayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A shared link (?step=N) opens the replay at that command.
  const [step, setStep] = useState(Math.max(0, Math.floor(startStep)));
  const [playing, setPlaying] = useState(false);
  type Share = { url: string; status: 'copying' | 'copied' | 'manual' };
  const [share, setShare] = useState<Share | null>(null);
  useEffect(() => {
    getReplay(room)
      .then((d) => setData(d as ReplayData))
      .catch((e: Error) => setError(e.message));
  }, [room]);

  const prepared = useMemo(() => {
    if (!data) return null;
    try {
      return { replay: prepareReplay(data), error: null };
    } catch (err) {
      return { replay: null, error: (err as Error).message };
    }
  }, [data]);
  const replay = prepared?.replay;
  const frame = useMemo(() => replay?.seek(step), [replay, step]);
  useEffect(() => {
    if (!playing || !replay || !frame || frame.step >= replay.total) return;
    const handle = setTimeout(() => {
      setStep(frame.step + 1);
      if (frame.step + 1 >= replay.total) setPlaying(false);
    }, prefs.lowMotion ? 600 : 250);
    return () => clearTimeout(handle);
  }, [playing, replay, frame, prefs.lowMotion]);

  const problem = error ?? prepared?.error;
  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!replay || !frame) return <p className="loading">...</p>;
  const seek = (position: number) => {
    const next = Math.max(0, Math.min(replay.total, position));
    setStep(next);
    if (next === replay.total) setPlaying(false);
  };
  const copyFrameLink = async () => {
    const url = `${location.origin}/replay/${room}?step=${frame.step}`;
    const pending: Share = { url, status: 'copying' };
    setShare(pending);
    let status: Share['status'] = 'manual';
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
        status = 'copied';
      }
    } catch {
      // A denied clipboard should not make the link unavailable.
    }
    setShare((current) => current === pending ? { url, status } : current);
  };
  const obs = observe(frame.state, SPECTATOR);
  const lines = frame.events.map((ev) => describe(replay.ctx, obs, ev)).filter(Boolean);
  return (
    <div className="game replay">
      <div className="game-main">
        <Board ctx={replay.ctx} obs={obs} selected={null} onSelect={() => {}} highlight={null} lowMotion={prefs.lowMotion}>
          <div className="center-stack">
            <h1 className="brand">{t('replay.title')}</h1>
            <Dice d={obs.lastDice} rollKey={frame.step} lowMotion={true} />
            <p className="good">{t('replay.verified')}</p>
            <p>{t('replay.step', { n: frame.step, total: replay.total })}</p>
            <input type="range" min={0} max={replay.total} value={frame.step} onChange={(e) => seek(Number(e.target.value))} aria-label={t('replay.step', { n: frame.step, total: replay.total })} />
            <div className="row">
              <button type="button" onClick={() => seek(frame.step - 1)}>
                ◀
              </button>
              <button type="button" className="primary" onClick={() => { if (!playing && frame.step === replay.total) setStep(0); setPlaying(!playing); }}>
                {playing ? t('replay.pause') : t('replay.play')}
              </button>
              <button type="button" onClick={() => seek(frame.step + 1)}>
                ▶
              </button>
              <button type="button" onClick={() => void copyFrameLink()}>
                {t('replay.share')}
              </button>
            </div>
            <div role="status">
              {share?.status === 'copied' && t('replay.copied')}
              {share?.status === 'manual' && t('replay.clipboardUnavailable')}
            </div>
            {share?.status === 'manual' && (
              <input type="text" readOnly value={share.url} aria-label={t('replay.shareLink')}
                onFocus={(event) => event.currentTarget.select()} />
            )}
          </div>
        </Board>
      </div>
      <aside className="side">
        <Players ctx={replay.ctx} obs={obs} seat={null} room={null} emotes={[]} />
        <section className="log">
          <h2>{t('panel.log')}</h2>
          <ol>
            {lines.slice(-40).map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ol>
        </section>
      </aside>
    </div>
  );
}
