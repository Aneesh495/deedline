// After-game replay. The journal and the revealed seed are fetched, the seed
// commitment is checked, and the engine re-executes every command locally,
// so each step shown is recomputed rather than trusted.

import { useEffect, useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import type { GameEvent, GameState, JournalEntry, JournalHeader } from '@deedline/engine';
import { SPECTATOR, apply, builtinBoard, makeContext, newGame, observe, ruleProfile, verifyCommitment } from '@deedline/engine';
import { t } from '../i18n/index.ts';
import { describe } from '../game/explain.ts';
import { getReplay } from '../net/api.ts';
import type { Prefs } from '../prefs.ts';
import { Board } from './Board.tsx';
import { Dice } from './Dice.tsx';
import { Players } from './Panels.tsx';

interface ReplayData {
  header: JournalHeader;
  entries: JournalEntry[];
  reveal: { seed: string; salt: string };
  board: string;
  rules: string;
}

export function Replay({ room, prefs, startStep = 0 }: { room: string; prefs: Prefs; startStep?: number }): ReactElement {
  const [data, setData] = useState<ReplayData | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A shared link (?step=N) opens the replay at that command.
  const [step, setStep] = useState(Math.max(0, Math.floor(startStep)));
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    getReplay(room)
      .then((d) => setData(d as ReplayData))
      .catch((e: Error) => setError(e.message));
  }, [room]);

  const built = useMemo(() => {
    if (!data) return null;
    const ctx = makeContext(builtinBoard(data.board), ruleProfile(data.rules));
    const states: GameState[] = [];
    const events: GameEvent[][] = [];
    const s = newGame(ctx, { seats: data.header.seats, seed: data.reveal.seed, options: data.header.options });
    states.push(JSON.parse(JSON.stringify(s)) as GameState);
    events.push([]);
    // Keep a bounded set of checkpoints: every state for short games, every
    // 4th for long ones, re-applying forward from the nearest checkpoint.
    for (const e of data.entries) {
      events.push(apply(ctx, s, e.seat, e.a));
      states.push(JSON.parse(JSON.stringify(s)) as GameState);
    }
    return { ctx, states, events, verified: verifyCommitment(data.header, data.reveal.seed, data.reveal.salt) };
  }, [data]);

  useEffect(() => {
    if (!playing || !built) return;
    const h = setInterval(() => setStep((x) => (x + 1 >= built.states.length ? (setPlaying(false), x) : x + 1)), prefs.lowMotion ? 600 : 250);
    return () => clearInterval(h);
  }, [playing, built]);

  if (error) return <p className="error" role="alert">{error}</p>;
  if (!built) return <p className="loading">...</p>;
  if (step >= built.states.length) setStep(built.states.length - 1);
  const s = built.states[Math.min(step, built.states.length - 1)]!;
  const obs = observe(s, SPECTATOR);
  const lines = built.events
    .slice(Math.max(0, step - 30), step + 1)
    .flat()
    .map((ev) => describe(built.ctx, obs, ev))
    .filter(Boolean);
  return (
    <div className="game replay">
      <div className="game-main">
        <Board ctx={built.ctx} obs={obs} selected={null} onSelect={() => {}} highlight={null} lowMotion={prefs.lowMotion}>
          <div className="center-stack">
            <h1 className="brand">{t('replay.title')}</h1>
            <Dice d={obs.lastDice} rollKey={step} lowMotion={true} />
            <p className={built.verified ? 'good' : 'warn'}>{built.verified ? t('replay.verified') : t('replay.unverified')}</p>
            <p>{t('replay.step', { n: step, total: built.states.length - 1 })}</p>
            <input type="range" min={0} max={built.states.length - 1} value={step} onChange={(e) => setStep(Number(e.target.value))} aria-label={t('replay.step', { n: step, total: built.states.length - 1 })} />
            <div className="row">
              <button type="button" onClick={() => setStep((x) => Math.max(0, x - 1))}>
                ◀
              </button>
              <button type="button" className="primary" onClick={() => setPlaying((p) => !p)}>
                {playing ? t('replay.pause') : t('replay.play')}
              </button>
              <button type="button" onClick={() => setStep((x) => Math.min(built.states.length - 1, x + 1))}>
                ▶
              </button>
              <button type="button" onClick={() => void navigator.clipboard?.writeText(`${location.origin}/replay/${room}?step=${step}`)}>
                {t('replay.share')}
              </button>
            </div>
          </div>
        </Board>
      </div>
      <aside className="side">
        <Players ctx={built.ctx} obs={obs} seat={null} room={null} emotes={[]} />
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
