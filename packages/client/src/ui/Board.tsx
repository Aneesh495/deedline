// The board: a 40-space ring on an 11 by 11 grid with the game controls in
// the middle. Every space is a button that opens its deed card, so the
// board works with a keyboard and a screen reader.

import type { ReactElement, ReactNode } from 'react';
import type { EngineContext, Observation, SpaceDef } from '@deedline/engine';
import { BANK } from '@deedline/engine';
import { money } from '../i18n/index.ts';
import { seatName } from '../game/explain.ts';
import {
  CommonsGlyph,
  FortuneGlyph,
  HouseGlyph,
  LaunchGlyph,
  LockupGlyph,
  PlazaGlyph,
  PowerGlyph,
  TaxGlyph,
  ToLockupGlyph,
  TransitGlyph,
  WaterGlyph,
} from './glyphs.tsx';

export const SEAT_COLORS = ['#e4572e', '#2a9d8f', '#e9b44c', '#7b5ea7', '#3b82c4', '#d1495b'];

export type Side = 'bottom' | 'left' | 'top' | 'right' | 'corner';

/** Grid cell for board index i on a 40-space ring (start at bottom right, clockwise). */
export function cellOf(i: number): { row: number; col: number; side: Side } {
  if (i === 0) return { row: 11, col: 11, side: 'corner' };
  if (i < 10) return { row: 11, col: 11 - i, side: 'bottom' };
  if (i === 10) return { row: 11, col: 1, side: 'corner' };
  if (i < 20) return { row: 11 - (i - 10), col: 1, side: 'left' };
  if (i === 20) return { row: 1, col: 1, side: 'corner' };
  if (i < 30) return { row: 1, col: 1 + (i - 20), side: 'top' };
  if (i === 30) return { row: 1, col: 11, side: 'corner' };
  return { row: 1 + (i - 30), col: 11, side: 'right' };
}

function glyph(def: SpaceDef): ReactNode {
  switch (def.kind) {
    case 'transit':
      return <TransitGlyph />;
    case 'utility':
      return /water|reservoir|aqueduct/i.test(def.name) ? <WaterGlyph /> : <PowerGlyph />;
    case 'deck':
      return def.deck === 'fortune' ? <FortuneGlyph /> : <CommonsGlyph />;
    case 'tax':
      return <TaxGlyph />;
    case 'start':
      return <LaunchGlyph />;
    case 'jail':
      return <LockupGlyph />;
    case 'rest':
      return <PlazaGlyph />;
    case 'goToJail':
      return <ToLockupGlyph />;
    default:
      return null;
  }
}

export interface BoardProps {
  ctx: EngineContext;
  obs: Observation;
  selected: number | null;
  onSelect: (i: number) => void;
  highlight: number | null;
  children?: ReactNode;
  lowMotion: boolean;
}

export function Board({ ctx, obs, selected, onSelect, highlight, children, lowMotion }: BoardProps): ReactElement {
  const spaces = ctx.b.config.spaces;
  if (spaces.length !== 40) {
    return <div className="board-unsupported">This board has {spaces.length} spaces; the visual board supports 40-space maps.</div>;
  }
  const groupColor = new Map(ctx.b.config.groups.map((g) => [g.id, g.color]));
  const sym = ctx.b.config.currency.symbol;
  return (
    <div className={`board${lowMotion ? ' low-motion' : ''}`} role="grid" aria-label="Game board">
      {spaces.map((def, i) => {
        const { row, col, side } = cellOf(i);
        const pr = obs.props[i];
        const here = obs.players.filter((p) => !p.bankrupt && p.pos === i);
        const color = def.kind === 'street' ? groupColor.get(def.group) : undefined;
        const owner = pr && pr.owner !== BANK ? pr.owner : null;
        const label = [
          def.name,
          'price' in def && owner === null ? `price ${money(def.price, sym)}` : '',
          owner !== null ? `owned by ${seatName(obs, owner)}` : '',
          pr?.mortgaged ? 'mortgaged' : '',
          pr && pr.level > 0 ? (pr.level === 5 ? 'hotel' : `${pr.level} houses`) : '',
          here.length ? `here: ${here.map((p) => seatName(obs, p.seat)).join(', ')}` : '',
        ]
          .filter(Boolean)
          .join(', ');
        return (
          <button
            key={i}
            type="button"
            className={`space ${side} kind-${def.kind}${selected === i ? ' selected' : ''}${highlight === i ? ' landed' : ''}${pr?.mortgaged ? ' mortgaged' : ''}`}
            style={{ gridRow: row, gridColumn: col, ...(owner !== null ? { ['--owner' as string]: SEAT_COLORS[owner % SEAT_COLORS.length] } : {}) }}
            aria-label={label}
            aria-pressed={selected === i}
            onClick={() => onSelect(i)}
          >
            {color && <span className="band" style={{ background: color }} />}
            <span className="space-body">
              {def.kind !== 'street' && <span className="glyph">{glyph(def)}</span>}
              <span className="space-name">{def.name}</span>
              {'price' in def && owner === null && <span className="space-price">{money(def.price, sym)}</span>}
              {def.kind === 'tax' && <span className="space-price">{money(def.amount, sym)}</span>}
            </span>
            {pr && pr.level > 0 && (
              <span className={`buildings${pr.level === 5 ? ' hotel' : ''}`} aria-hidden>
                {pr.level === 5 ? (
                  <span className="hotel-bar" />
                ) : (
                  Array.from({ length: pr.level }, (_, k) => (
                    <span key={k} className="house">
                      <HouseGlyph />
                    </span>
                  ))
                )}
              </span>
            )}
            {owner !== null && <span className="owner-chip" aria-hidden />}
            {here.length > 0 && (
              <span className="tokens" aria-hidden>
                {here.map((p) => (
                  <span key={p.seat} className={`token${p.inJail ? ' jailed' : ''}${obs.active === p.seat ? ' active' : ''}`} style={{ background: SEAT_COLORS[p.seat % SEAT_COLORS.length] }}>
                    {seatName(obs, p.seat).slice(0, 1).toUpperCase()}
                  </span>
                ))}
              </span>
            )}
          </button>
        );
      })}
      <div className="board-center">{children}</div>
    </div>
  );
}
