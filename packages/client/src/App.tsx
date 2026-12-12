// Top-level routing with the History API:
//   /                      home
//   /r/<room>?invite=<c>   join or rejoin a room (lobby, game, spectate)
//   /local                 pass-and-play on this device
//   /replay/<room>         after-game replay

import { useEffect, useState } from 'react';
import type { ReactElement } from 'react';
import { t } from './i18n/index.ts';
import { LocalSource } from './game/local.ts';
import type { LocalSeat } from './game/local.ts';
import { RemoteSource } from './game/remote.ts';
import type { GameSource, GameView } from './game/source.ts';
import { joinRoom, loadToken, saveToken, spectateRoom } from './net/api.ts';
import type { Prefs } from './prefs.ts';
import { loadPrefs, savePrefs } from './prefs.ts';
import { GameScreen } from './ui/GameScreen.tsx';
import { Home } from './ui/Home.tsx';
import { Lobby } from './ui/Lobby.tsx';
import { Replay } from './ui/Replay.tsx';

function usePath(): [string, (p: string) => void] {
  const [path, setPath] = useState(location.pathname + location.search);
  useEffect(() => {
    const on = () => setPath(location.pathname + location.search);
    window.addEventListener('popstate', on);
    return () => window.removeEventListener('popstate', on);
  }, []);
  return [path, (p: string) => {
    history.pushState(null, '', p);
    setPath(p);
  }];
}

function useSource(source: GameSource | null): GameView | null {
  const [view, setView] = useState<GameView | null>(source ? source.current() : null);
  useEffect(() => (source ? source.subscribe(setView) : undefined), [source]);
  return view;
}

function RoomRoute({ room, invite, prefs, watch }: { room: string; invite: string; prefs: Prefs; watch: boolean }): ReactElement {
  const [source, setSource] = useState<GameSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let src: RemoteSource | null = null;
    let disposed = false;
    const saved = loadToken(room);
    const connect = (token: string) => {
      if (disposed) return;
      src = new RemoteSource({ room, token });
      setSource(src);
    };
    const showError = (e: Error) => {
      if (!disposed) setError(e.message);
    };
    if (saved && !watch) connect(saved.token);
    else if (watch)
      // A spectator link asks for a read-only token and never takes a seat.
      spectateRoom(room, invite)
        .then((r) => connect(r.token))
        .catch(showError);
    else
      joinRoom(room, invite, prefs.name || 'Player')
        .then((r) => {
          // The server already reserved this seat, so retain its token for rejoining.
          saveToken(r.roomId, r.token, r.invite);
          connect(r.token);
        })
        .catch(showError);
    return () => {
      disposed = true;
      src?.close();
    };
  }, [room]);
  const view = useSource(source);
  if (error) return <p className="error" role="alert">{t('home.error', { message: error })}</p>;
  if (!source || !view || !view.room) return <p className="loading">{t('conn.reconnecting')}</p>;
  if (view.room.phase === 'lobby' && view.role === 'spectator') return <p className="loading">{t('lobby.spectatorWait')}</p>;
  if (view.room.phase === 'lobby') return <Lobby room={view.room} seat={view.seat} invite={loadToken(room)?.invite ?? invite} source={source} />;
  return <GameScreen view={view} source={source} prefs={prefs} />;
}

function LocalRoute({ seats, prefs }: { seats: LocalSeat[]; prefs: Prefs }): ReactElement {
  const [source] = useState(() => new LocalSource(seats));
  useEffect(() => () => source.close(), [source]);
  const view = useSource(source);
  if (!view) return <p className="loading">...</p>;
  return <GameScreen view={view} source={source} prefs={prefs} />;
}

export function App(): ReactElement {
  const [path, go] = usePath();
  const [prefs, setPrefsState] = useState<Prefs>(loadPrefs);
  const [localSeats, setLocalSeats] = useState<LocalSeat[] | null>(null);
  const setPrefs = (p: Prefs) => {
    setPrefsState(p);
    savePrefs(p);
  };
  useEffect(() => {
    document.documentElement.classList.toggle('low-motion', prefs.lowMotion);
  }, [prefs.lowMotion]);
  const url = new URL(path, location.origin);
  const room = url.pathname.match(/^\/r\/([a-z0-9]{6,20})$/i);
  const replay = url.pathname.match(/^\/replay\/([a-z0-9]{6,20})$/i);
  let body: ReactElement;
  if (room) body = <RoomRoute room={room[1]!.toLowerCase()} invite={url.searchParams.get('invite') ?? ''} prefs={prefs} watch={url.searchParams.get('watch') === '1'} />;
  else if (replay) body = <Replay key={replay[1]!.toLowerCase()} room={replay[1]!.toLowerCase()} prefs={prefs} startStep={Number(url.searchParams.get('step') ?? 0) || 0} />;
  else if (url.pathname === '/local' && localSeats) body = <LocalRoute seats={localSeats} prefs={prefs} />;
  else
    body = (
      <Home
        prefs={prefs}
        setPrefs={setPrefs}
        go={go}
        startLocal={(seats) => {
          setLocalSeats(seats);
          go('/local');
        }}
      />
    );
  return (
    <>
      <nav className="topbar">
        <a href="/" onClick={(e) => { e.preventDefault(); go('/'); }} className="logo" aria-label="Deedline home">
          Deedline
        </a>
      </nav>
      {body}
    </>
  );
}
