// Landing screen. "Play now" is one click to a running game: it creates an
// invite-only room with three bots and starts it. Private rooms, joining by
// link, pass-and-play and replays are one step further.

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import type { RoomView } from '@deedline/protocol';
import { t } from '../i18n/index.ts';
import { createRoom, openRooms, parseInvite, saveToken } from '../net/api.ts';
import type { Prefs } from '../prefs.ts';
import type { LocalSeat } from '../game/local.ts';

export interface HomeProps {
  prefs: Prefs;
  setPrefs: (p: Prefs) => void;
  go: (path: string) => void;
  startLocal: (seats: LocalSeat[]) => void;
}

export function Home({ prefs, setPrefs, go, startLocal }: HomeProps): ReactElement {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [humans, setHumans] = useState(2);
  const [bots, setBots] = useState(1);
  const name = prefs.name || 'Player';

  const create = async (quick: boolean) => {
    setBusy(quick ? 'quick' : 'private');
    setError(null);
    try {
      const r = await createRoom({ name: quick ? `${name}'s game` : `${name}'s room`, privacy: 'invite', bots: quick ? ['standard', 'standard', 'easy'] : [], autostart: quick, playerName: name });
      saveToken(r.roomId, r.token, r.invite);
      go(`/r/${r.roomId}?invite=${r.invite}`);
    } catch (e) {
      setError(t('home.error', { message: (e as Error).message }));
    } finally {
      setBusy(null);
    }
  };

  const parsed = parseInvite(code);
  const [open, setOpen] = useState<RoomView[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => openRooms().then((r) => live && setOpen(r)).catch(() => live && setOpen([]));
    load();
    const h = setInterval(load, 10_000);
    return () => {
      live = false;
      clearInterval(h);
    };
  }, []);
  return (
    <main className="home">
      <header>
        <h1>{t('app.title')}</h1>
        <p className="tagline">{t('app.tagline')}</p>
      </header>
      <label className="name">
        {t('home.name')}
        <input value={prefs.name} maxLength={24} placeholder="Player" onChange={(e) => setPrefs({ ...prefs, name: e.target.value })} autoComplete="nickname" />
      </label>
      <div className="cards">
        <section className="card hero">
          <button type="button" className="primary big" onClick={() => void create(true)} disabled={busy !== null} aria-describedby="quick-hint">
            {busy === 'quick' ? '...' : t('home.playNow')}
          </button>
          <p id="quick-hint" className="hint">{t('home.playNowHint')}</p>
        </section>
        <section className="card">
          <button type="button" onClick={() => void create(false)} disabled={busy !== null} aria-describedby="private-hint">
            {t('home.private')}
          </button>
          <p id="private-hint" className="hint">{t('home.privateHint')}</p>
        </section>
        <section className="card">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (parsed) go(`/r/${parsed.room}?invite=${parsed.invite}${parsed.watch ? '&watch=1' : ''}`);
            }}
          >
            <label>
              {t('home.code')}
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="https://.../r/abc123?invite=xyz" aria-describedby="code-hint" />
            </label>
            <button type="submit" disabled={!parsed}>
              {t('home.join')}
            </button>
            <p id="code-hint" className="hint">{t('home.codeHint')}</p>
          </form>
        </section>
        <section className="card">
          <h2>{t('home.local')}</h2>
          <p className="hint">{t('home.localHint')}</p>
          <label>
            {t('home.localSeats')} <input type="number" min={1} max={6} value={humans} onChange={(e) => setHumans(Math.max(1, Math.min(6, Number(e.target.value) || 1)))} />
          </label>
          <label>
            {t('home.localBots')} <input type="number" min={0} max={5} value={bots} onChange={(e) => setBots(Math.max(0, Math.min(5, Number(e.target.value) || 0)))} />
          </label>
          <button
            type="button"
            disabled={humans + bots < 2 || humans + bots > 6}
            onClick={() =>
              startLocal([
                ...Array.from({ length: humans }, (_, i) => ({ name: i === 0 ? name : `Player ${i + 1}`, bot: null })),
                ...Array.from({ length: bots }, (_, i) => ({ name: `Bot ${i + 1}`, bot: 'standard' as const })),
              ])
            }
          >
            {t('home.start')}
          </button>
        </section>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <section className="how open-rooms" aria-live="polite">
        <h2>{t('home.openRooms')}</h2>
        {open && open.length === 0 && <p className="hint">{t('home.openRoomsNone')}</p>}
        <div className="row">
          {(open ?? []).map((r) => (
            <button key={r.id} type="button" disabled={r.seats.length >= 6} onClick={() => go(`/r/${r.id}?invite=open`)}>
              {t('home.joinOpen', { name: r.name, seats: r.seats.length })}
            </button>
          ))}
        </div>
      </section>
      <section className="how">
        <h2>{t('home.how')}</h2>
        <ol>
          {(['home.how.1', 'home.how.2', 'home.how.3', 'home.how.4', 'home.how.5'] as const).map((k) => (
            <li key={k}>{t(k)}</li>
          ))}
        </ol>
      </section>
      <section className="settings-inline">
        <label>
          <input type="checkbox" checked={prefs.lowMotion} onChange={(e) => setPrefs({ ...prefs, lowMotion: e.target.checked })} /> {t('settings.motion')}
        </label>
        <label>
          <input type="checkbox" checked={prefs.sound} onChange={(e) => setPrefs({ ...prefs, sound: e.target.checked })} /> {t('settings.sound')}
        </label>
      </section>
      <footer className="fine">Deedline is an original game. Not affiliated with Hasbro; MONOPOLY is a trademark of Hasbro.</footer>
    </main>
  );
}
