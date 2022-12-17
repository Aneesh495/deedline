// Deed details and the "My deeds" manager. Each management button shows
// what it would do (cost, refund, new rent) before it is pressed, and when
// disabled, the engine's reason.

import type { ReactElement } from 'react';
import type { Action, EngineContext, Observation, Seat, StreetDef } from '@deedline/engine';
import { BANK, propertyDef } from '@deedline/engine';
import { money, t } from '../i18n/index.ts';
import { currentRent, seatName, spaceName } from '../game/explain.ts';
import type { PanelProps } from './DecisionPanel.tsx';
import { ActButton } from './DecisionPanel.tsx';

export function DeedCard({ ctx, obs, space, onClose, props }: { ctx: EngineContext; obs: Observation; space: number; onClose: () => void; props: PanelProps | null }): ReactElement {
  const def = ctx.b.config.spaces[space]!;
  const pr = obs.props[space];
  const group = def.kind === 'street' ? ctx.b.config.groups.find((g) => g.id === def.group) : undefined;
  return (
    <div className="deed-card" role="dialog" aria-label={def.name}>
      <div className="deed-head" style={group ? { background: group.color } : {}}>
        <strong>{def.name}</strong>
        {group && <span>{group.name}</span>}
      </div>
      {def.kind === 'street' && (
        <table className="rents">
          <tbody>
            <tr><td>Rent</td><td>{money(def.rents[0])}</td></tr>
            <tr><td>Full set</td><td>{money(def.rents[0] * ctx.r.rent.fullSetMultiplier)}</td></tr>
            {[1, 2, 3, 4].map((l) => (
              <tr key={l} className={pr?.level === l ? 'now' : ''}><td>{l} house{l > 1 ? 's' : ''}</td><td>{money(def.rents[l]!)}</td></tr>
            ))}
            <tr className={pr?.level === 5 ? 'now' : ''}><td>Hotel</td><td>{money(def.rents[5])}</td></tr>
            <tr><td>Building cost</td><td>{money(def.houseCost)} each</td></tr>
          </tbody>
        </table>
      )}
      {def.kind === 'transit' && (
        <table className="rents">
          <tbody>
            {def.rents.map((r, k) => (
              <tr key={k}><td>{k + 1} owned</td><td>{money(r)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      {def.kind === 'utility' && <p>{def.multipliers.map((m, k) => `${k + 1} owned: ${m}x dice`).join(' · ')}</p>}
      {'price' in def && (
        <p className="deed-money">
          Price {money(def.price)} · Mortgage {money(def.mortgage)} · Lift {money(def.unmortgage)}
        </p>
      )}
      {def.kind === 'tax' && <p>Pay {money(def.amount)} to the bank.</p>}
      {pr && (
        <p>
          {pr.owner === BANK ? 'Unowned' : `Owner: ${seatName(obs, pr.owner)}`}
          {pr.mortgaged ? ' · mortgaged' : ''}
          {pr.owner !== BANK && !pr.mortgaged ? ` · rent now ${money(currentRent(ctx, obs, space))}` : ''}
        </p>
      )}
      {props && pr && pr.owner === props.seat && <ManageRow props={props} space={space} />}
      <button type="button" onClick={onClose}>
        {t('common.close')}
      </button>
    </div>
  );
}

function ManageRow({ props, space }: { props: PanelProps; space: number }): ReactElement {
  const { ctx, obs } = props;
  const def = propertyDef(ctx.b, space);
  const pr = obs.props[space]!;
  const items: { label: string; action: Action }[] = [];
  if (def.kind === 'street') {
    const sd = def as StreetDef;
    const next = Math.min(5, pr.level + 1);
    items.push({ label: t('deeds.preview.build', { cost: money(sd.houseCost), rent: money(sd.rents[next]!) }), action: { t: 'build', space } });
    if (pr.level > 0) items.push({ label: t('deeds.preview.sell', { refund: money(sd.houseCost / 2) }), action: { t: 'sell', space } });
  }
  if (pr.mortgaged) items.push({ label: t('deeds.preview.unmortgage', { cost: money(def.unmortgage) }), action: { t: 'unmortgage', space } });
  else items.push({ label: t('deeds.preview.mortgage', { value: money(def.mortgage) }), action: { t: 'mortgage', space } });
  return (
    <div className="manage">
      {items.map((x) => (
        <ActButton key={x.action.t} label={x.label} action={x.action} props={props} />
      ))}
    </div>
  );
}

export function DeedsPanel({ props, onClose }: { props: PanelProps; onClose: () => void }): ReactElement {
  const { ctx, obs, seat } = props;
  if (seat === null) return <div />;
  const owned = ctx.b.properties.filter((i) => obs.props[i]!.owner === seat);
  const byGroup = new Map<string, number[]>();
  for (const i of owned) {
    const def = ctx.b.config.spaces[i]!;
    const key = def.kind === 'street' ? def.group : def.kind;
    byGroup.set(key, [...(byGroup.get(key) ?? []), i]);
  }
  const groupName = (k: string) => ctx.b.config.groups.find((g) => g.id === k)?.name ?? (k === 'transit' ? 'Transit' : 'Utilities');
  const legal = props.legal;
  return (
    <div className="sheet" role="dialog" aria-label={t('deeds.title')}>
      <div className="sheet-head">
        <h2>{t('deeds.title')}</h2>
        <button type="button" onClick={onClose} aria-label={t('common.close')}>
          ×
        </button>
      </div>
      {owned.length === 0 && <p>{t('deeds.none')}</p>}
      {[...byGroup.entries()].map(([g, list]) => {
        const color = ctx.b.config.groups.find((x) => x.id === g)?.color;
        const full = ctx.b.groupStreets.get(g)?.every((j) => obs.props[j]!.owner === seat);
        return (
          <section key={g} className="deed-group">
            <h3>
              {color && <span className="swatch" style={{ background: color }} />}
              {groupName(g)}
              {full ? ' · full set' : ''}
            </h3>
            {list.map((i) => {
              const pr = obs.props[i]!;
              return (
                <div key={i} className="deed-row">
                  <div className="deed-info">
                    <strong>{spaceName(ctx, i)}</strong>
                    <span>
                      {pr.mortgaged ? t('deeds.mortgaged') : t('deeds.rent', { rent: money(currentRent(ctx, obs, i)) })}
                      {pr.level === 5 ? ` · ${t('deeds.hotel')}` : pr.level > 0 ? ` · ${t('deeds.level', { level: pr.level })}` : ''}
                    </span>
                  </div>
                  <ManageRow props={props} space={i} />
                </div>
              );
            })}
            {legal?.sellGroups.some((x) => x.group === g) && (
              <ActButton label={t('act.sellSet')} action={{ t: 'sellGroup', group: g, levels: new Array<number>(ctx.b.groupStreets.get(g)!.length).fill(0) }} props={props} />
            )}
          </section>
        );
      })}
    </div>
  );
}
