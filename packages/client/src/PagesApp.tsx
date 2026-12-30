import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { LocalSource } from './game/local.ts';
import type { LocalSeat } from './game/local.ts';
import type { GameView } from './game/source.ts';
import { loadPrefs } from './prefs.ts';
import { GameScreen } from './ui/GameScreen.tsx';
import { t } from './i18n/index.ts';

interface Table {
  seats: LocalSeat[];
  seed?: string;
}
function OfflineTable({ table }: { table: Table }): ReactElement {
  const [source] = useState(() => new LocalSource(table.seats, table.seed));
  const [view, setView] = useState<GameView>(() => source.current());
  useEffect(() => {
    const stop = source.subscribe(setView);
    return () => { stop(); source.close(); };
  }, [source]);
  const [prefs] = useState(() => ({ ...loadPrefs(), sound: false }));
  return <GameScreen view={view} source={source} prefs={prefs} />;
}
export function PagesApp(): ReactElement {
  const [table, setTable] = useState<Table | null>(null);
  const [humans, setHumans] = useState(2);
  const [bots, setBots] = useState(0);
  const [seed, setSeed] = useState('');
  const [confirm, setConfirm] = useState(false);
  const valid = Number.isInteger(humans) && Number.isInteger(bots) &&
    humans >= 1 && humans <= 6 && bots >= 0 && bots <= 5 &&
    humans + bots >= 2 && humans + bots <= 6;
  const launch = (h: number, b: number) => {
    setConfirm(false);
    setTable({
      seats: [
        ...Array.from({ length: h }, (_, i) => ({ name: `Player ${i + 1}`, bot: null })),
        ...Array.from({ length: b }, (_, i) => ({ name: `Bot ${i + 1}`, bot: 'standard' as const })),
      ],
      ...(seed.trim() ? { seed: seed.trim() } : {}),
    });
  };
  return (
    <>
      <nav className="topbar">
        <button type="button" className="logo" aria-label="Deedline local home"
          onClick={() => { if (table) setConfirm(true); }}>Deedline</button>
        <span className="hint">Local table · offline game</span>
      </nav>
      {confirm && <section role="dialog" aria-label="Return to setup" className="card">
        <p>End this local session and return to setup?</p>
        <button type="button" onClick={() => { setConfirm(false); setTable(null); }}>End local session</button>
        <button type="button" onClick={() => setConfirm(false)}>Keep playing</button>
      </section>}
      {table ? <OfflineTable table={table} /> :
        <main className="home">
          <header><h1>{t('app.title')}</h1><p className="tagline">{t('app.tagline')}</p></header>
          <p className="hint">Play the original Harbor board and native TypeScript rules on this device. No rooms, server, real money or account. Local sessions are not saved on refresh.</p>
          <div className="cards">
            <section className="card hero">
              <button type="button" className="primary big" onClick={() => launch(1,3)}>Play local bots</button>
              <p className="hint">One player, three standard heuristic bots.</p>
            </section>
            <section className="card">
              <h2>{t('home.local')}</h2>
              <p className="hint">Share this device with up to six seats.</p>
              <label>{t('home.localSeats')} <input type="number" min={1} max={6} step={1} value={humans}
                onChange={(e) => setHumans(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)} /></label>
              <label>{t('home.localBots')} <input type="number" min={0} max={5} step={1} value={bots}
                onChange={(e) => setBots(Number.isFinite(e.target.valueAsNumber) ? e.target.valueAsNumber : 0)} /></label>
              <label>Optional local game seed <input value={seed} maxLength={80} onChange={(e) => setSeed(e.target.value)} /></label>
              <button type="button" disabled={!valid} onClick={() => launch(humans,bots)}>Start local table</button>
            </section>
          </div>
          <section className="how"><h2>{t('home.how')}</h2>
            <ol>{(['home.how.1','home.how.2','home.how.3','home.how.4','home.how.5'] as const).map((k) => <li key={k}>{t(k)}</li>)}</ol>
          </section>
          <footer className="fine">Original Harbor board, art and card copy. Not affiliated with Hasbro. <a href="https://github.com/Aneesh495/deedline">Full project source</a>.</footer>
        </main>
      }
    </>
  );
}
