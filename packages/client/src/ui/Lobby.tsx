// Room lobby: seats, invite link, bots and settings. Only the host can
// change the room; everyone sees why the start button is disabled.

import { useState } from 'react';
import type { ReactElement } from 'react';
import type { Seat } from '@deedline/engine';
import type { RoomView } from '@deedline/protocol';
import { t } from '../i18n/index.ts';
import { inviteLink, spectatorLink } from '../net/api.ts';
import type { GameSource } from '../game/source.ts';
import { SEAT_COLORS } from './Board.tsx';

export function Lobby({ room, seat, invite, source }: { room: RoomView; seat: Seat | null; invite: string; source: GameSource }): ReactElement {
  const [copied, setCopied] = useState(false);
  const me = seat !== null ? room.seats[seat] : undefined;
  const host = !!me?.isHost;
  const link = inviteLink(room.id, invite);
  const canStart = room.seats.length >= 2 && room.seats.length <= 6;
  return (
    <div className="lobby">
      <h1>{room.name}</h1>
      <p className="hint">{room.privacy === 'invite' ? t('lobby.private') : t('lobby.open')}</p>
      <section className="invite">
        <h2>{t('lobby.invite')}</h2>
        <div className="row">
          <input readOnly value={link} aria-label={t('lobby.invite')} onFocus={(e) => e.currentTarget.select()} />
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard?.writeText(link).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            {copied ? t('lobby.copied') : t('lobby.copy')}
          </button>
        </div>
        <p className="hint">
          {t('lobby.code')}: <code>{room.id}/{invite}</code>
        </p>
        <div className="row">
          <button type="button" onClick={() => void navigator.clipboard?.writeText(spectatorLink(room.id, invite))}>
            {t('lobby.copyWatch')}
          </button>
          <span className="hint">{t('lobby.watchHint')}</span>
        </div>
      </section>
      <section>
        <h2>{t('lobby.seats')} ({room.seats.length}/6)</h2>
        <ol className="seats">
          {room.seats.map((s) => (
            <li key={s.index}>
              <span className="dot" style={{ background: SEAT_COLORS[s.index % SEAT_COLORS.length] }} />
              <span>
                {s.name}
                {s.index === seat && ` (${t('lobby.you')})`}
                {s.isHost && ` · ${t('lobby.host')}`}
                {s.kind === 'human' && !s.connected && ` · ${t('lobby.away')}`}
              </span>
              {host && s.index !== seat && (
                <button type="button" onClick={() => source.lobby({ op: 'removeSeat', index: s.index })}>
                  {t('lobby.remove')}
                </button>
              )}
            </li>
          ))}
        </ol>
        {host && room.seats.length < 6 && (
          <div className="row">
            {(['easy', 'standard', 'expert'] as const).map((lv) => (
              <button key={lv} type="button" onClick={() => source.lobby({ op: 'addBot', level: lv })}>
                + {t(`lobby.bot.${lv}`)}
              </button>
            ))}
          </div>
        )}
      </section>
      {host && (
        <section className="settings">
          <h2>{t('lobby.settings')}</h2>
          <label>
            {t('lobby.timer')}{' '}
            <input type="number" min={0} max={600} value={room.settings.turnSeconds} onChange={(e) => source.lobby({ op: 'settings', settings: { turnSeconds: Math.max(0, Math.min(600, Number(e.target.value) || 0)) } })} />
          </label>
          <label>
            <input type="checkbox" checked={room.settings.takeoverOnDisconnect} onChange={(e) => source.lobby({ op: 'settings', settings: { takeoverOnDisconnect: e.target.checked } })} /> {t('lobby.takeover')}
          </label>
          <label>
            {t('lobby.board')}{' '}
            <select value={room.settings.board} onChange={(e) => source.lobby({ op: 'settings', settings: { board: e.target.value } })}>
              <option value="harbor">Deedline Harbor (classic economy)</option>
              <option value="meridian">Meridian Valley (variant economy)</option>
            </select>
          </label>
          <label>
            {t('lobby.rules')}{' '}
            <select value={room.settings.rules} onChange={(e) => source.lobby({ op: 'settings', settings: { rules: e.target.value } })}>
              <option value="classic-2025">Classic (2025 instructions)</option>
              <option value="variant-transfer-fee">Variant: fee on receiving mortgaged deeds</option>
            </select>
          </label>
        </section>
      )}
      <div className="row">
        {host ? (
          <span className="act">
            <button type="button" className="primary" disabled={!canStart} onClick={() => source.lobby({ op: 'start' })}>
              {t('lobby.start')}
            </button>
            {!canStart && <span className="why">{t('lobby.need')}</span>}
          </span>
        ) : (
          <p>{t('lobby.waitHost')}</p>
        )}
      </div>
    </div>
  );
}
