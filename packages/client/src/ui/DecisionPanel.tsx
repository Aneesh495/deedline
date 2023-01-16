// The decision panel shows exactly what the viewing seat must or may do
// right now, with every disabled control explaining why. One component per
// decision frame: turn, purchase, auction, debt, shortage, placement, fee.

import { useMemo, useState } from 'react';
import type { ReactElement } from 'react';
import type { Action, EngineContext, LegalSet, Observation, PublicFrame, Seat, StreetDef } from '@deedline/engine';
import { BANK, liquidationValue, propertyDef } from '@deedline/engine';
import { determinize } from '@deedline/agents';
import { Rng } from '@deedline/engine';
import { money, t } from '../i18n/index.ts';
import { seatName, spaceName, whyNot } from '../game/explain.ts';
import { Coach } from './Coach.tsx';

export interface PanelProps {
  ctx: EngineContext;
  obs: Observation;
  legal: LegalSet | null;
  seat: Seat | null;
  act: (a: Action) => void;
  openDeeds: () => void;
  openTrade: () => void;
  /** Standing "pass this auction" instruction, keyed by auction identity. */
  autoPass?: string | null;
  setAutoPass?: (key: string | null) => void;
}

/** Identity of the auction on top of the stack, stable across bids. */
export function auctionKey(obs: Observation): string | null {
  const f = obs.stack[obs.stack.length - 1];
  return f?.k === 'auction' ? `${obs.turn}:${f.reason}:${JSON.stringify(f.item)}` : null;
}

/** Why the trade builder cannot open right now, in plain words. */
function tradeClosedReason(props: PanelProps): string | null {
  if (props.legal?.canPropose) return null;
  return t('trade.closed');
}

/** A button that is disabled with a visible reason when the engine says no. */
export function ActButton({ label, action, props, primary, hotkey }: { label: string; action: Action; props: PanelProps; primary?: boolean; hotkey?: string }): ReactElement {
  const reason = whyNot(props.ctx, props.obs, props.seat, action);
  return (
    <span className="act">
      <button type="button" className={primary ? 'primary' : ''} disabled={reason !== null} aria-describedby={reason ? `why-${label}` : undefined} onClick={() => props.act(action)} data-hotkey={hotkey}>
        {label}
        {hotkey && <kbd>{hotkey}</kbd>}
      </button>
      {reason && (
        <span className="why" id={`why-${label}`}>
          {reason}
        </span>
      )}
    </span>
  );
}

function top(obs: Observation): PublicFrame | undefined {
  return obs.stack[obs.stack.length - 1];
}

export function DecisionPanel(props: PanelProps): ReactElement {
  const { obs, seat } = props;
  const f = top(obs);
  const mine = props.legal?.mustAct ?? false;
  if (obs.status === 'finished' || obs.status === 'capped') {
    return (
      <div className="decision over">
        <h2>{t('turn.over')}</h2>
        <p>{obs.winner !== null ? t('turn.winner', { name: seatName(obs, obs.winner) }) : t('turn.capped')}</p>
      </div>
    );
  }
  if (!f) return <div className="decision" />;
  switch (f.k) {
    case 'orderRoll':
      return (
        <div className="decision">
          <h2>{t('turn.order')}</h2>
          {mine ? <ActButton label={t('act.rollOrder')} action={{ t: 'rollOrder' }} props={props} primary hotkey="R" /> : <Waiting obs={obs} seats={f.contenders.filter((_, i) => f.rolls[i] === null)} />}
        </div>
      );
    case 'turn':
      return <TurnPanel {...props} frame={f} />;
    case 'buy':
      return f.seat === seat ? <BuyPanel {...props} space={f.space} /> : <Waiting obs={obs} seats={[f.seat]} note={t('buy.title', { name: spaceName(props.ctx, f.space) })} />;
    case 'auction':
      return <AuctionPanel {...props} frame={f} />;
    case 'debt':
      return f.debtor === seat ? <DebtPanel {...props} frame={f} /> : <Waiting obs={obs} seats={[f.debtor]} note={t('ev.debt', { name: seatName(obs, f.debtor), amount: money(f.amount) })} />;
    case 'shortage':
      return <ShortagePanel {...props} frame={f} />;
    case 'place':
      return f.seat === seat ? <PlacePanel {...props} type={f.type} /> : <Waiting obs={obs} seats={[f.seat]} />;
    case 'transferFee':
      return f.seat === seat ? <FeePanel {...props} spaces={f.spaces} /> : <Waiting obs={obs} seats={[f.seat]} />;
    default:
      return <div className="decision" />;
  }
}

function Waiting({ obs, seats, note }: { obs: Observation; seats: Seat[]; note?: string }): ReactElement {
  return (
    <div className="decision waiting" aria-live="polite">
      {note && <h2>{note}</h2>}
      <p>{t('turn.waitingFor', { name: seats.map((s) => seatName(obs, s)).join(', ') })}</p>
    </div>
  );
}

function TurnPanel(props: PanelProps & { frame: Extract<PublicFrame, { k: 'turn' }> }): ReactElement {
  const { obs, seat, frame, ctx } = props;
  const active = obs.active === seat;
  const me = seat !== null ? obs.players[seat] : null;
  if (!active) {
    return (
      <div className="decision">
        <h2>{t('turn.of', { name: seatName(obs, obs.active) })}</h2>
        <div className="row">
          <button type="button" onClick={props.openDeeds}>
            {t('act.deeds')} <kbd>M</kbd>
          </button>
          <TradeButton {...props} />
        </div>
      </div>
    );
  }
  const again = frame.step === 'pre' && frame.rolled;
  return (
    <div className="decision">
      <h2>{t('turn.yours')}</h2>
      {me?.inJail && frame.step === 'pre' && !frame.rolled && (
        <div className="row">
          <ActButton label={t('act.payFine', { fine: money(ctx.r.jail.fine) })} action={{ t: 'payJailFine' }} props={props} />
          {me.cards.length > 0 && <ActButton label={t('act.useCard')} action={{ t: 'useJailCard' }} props={props} />}
        </div>
      )}
      <div className="row">
        {frame.step === 'pre' ? (
          <ActButton label={again ? t('act.rollAgain') : t('act.roll')} action={{ t: 'roll' }} props={props} primary hotkey="R" />
        ) : (
          <ActButton label={t('act.endTurn')} action={{ t: 'endTurn' }} props={props} primary hotkey="E" />
        )}
      </div>
      <div className="row">
        <button type="button" onClick={props.openDeeds}>
          {t('act.deeds')} <kbd>M</kbd>
        </button>
        <TradeButton {...props} />
      </div>
    </div>
  );
}

function TradeButton(props: PanelProps): ReactElement {
  const why = tradeClosedReason(props);
  return (
    <span className="act">
      <button type="button" onClick={props.openTrade} disabled={why !== null}>
        {t('act.trade')} <kbd>T</kbd>
      </button>
      {why && <span className="why">{why}</span>}
    </span>
  );
}

function BuyPanel(props: PanelProps & { space: number }): ReactElement {
  const { ctx, obs, seat, space } = props;
  const def = propertyDef(ctx.b, space);
  const cash = obs.players[seat!]!.cash;
  const short = def.price - cash;
  return (
    <div className="decision">
      <h2>{t('buy.title', { name: def.name })}</h2>
      <Coach id="buy" />
      <p>{t('buy.price', { price: money(def.price) })}</p>
      {short > 0 ? <p className="warn">{t('buy.short', { need: money(short) })}</p> : <p>{t('buy.after', { cash: money(cash - def.price) })}</p>}
      <p className="hint">{t('buy.auctionNote')}</p>
      <div className="row">
        <ActButton label={t('act.buy', { price: money(def.price) })} action={{ t: 'buy' }} props={props} primary hotkey="B" />
        <ActButton label={t('act.decline')} action={{ t: 'decline' }} props={props} hotkey="D" />
      </div>
      {short > 0 && <RaiseCash {...props} need={short} />}
    </div>
  );
}

/**
 * Inline cash raising for purchase and auction decisions: the deeds that
 * can be mortgaged right now, cheapest income loss first, so a player who is
 * short does not have to leave the decision to find them.
 */
function RaiseCash(props: PanelProps & { need?: number }): ReactElement | null {
  const { ctx, legal } = props;
  if (!legal || (!legal.mortgage.length && !legal.sell.length)) return null;
  const options = legal.mortgage
    .map((i) => ({ i, value: propertyDef(ctx.b, i).mortgage }))
    .sort((a, b) => a.value - b.value)
    .slice(0, 3);
  return (
    <div className="raise">
      <h3>{props.need ? t('raise.titleNeed', { need: money(props.need) }) : t('raise.title')}</h3>
      <div className="row">
        {options.map((o) => (
          <ActButton key={o.i} label={t('raise.mortgage', { name: spaceName(ctx, o.i), value: money(o.value) })} action={{ t: 'mortgage', space: o.i }} props={props} />
        ))}
        <button type="button" onClick={props.openDeeds}>
          {t('act.deeds')}
        </button>
      </div>
    </div>
  );
}

function itemName(ctx: EngineContext, item: Extract<PublicFrame, { k: 'auction' }>['item']): string {
  return item.kind === 'deed' ? spaceName(ctx, item.space) : t(item.type === 'house' ? 'auction.house' : 'auction.hotel');
}

function AuctionPanel(props: PanelProps & { frame: Extract<PublicFrame, { k: 'auction' }> }): ReactElement {
  const { ctx, obs, seat, frame, legal } = props;
  const [custom, setCustom] = useState('');
  const isBidder = seat !== null && frame.bidders.includes(seat);
  const leading = frame.leader === seat;
  const passed = seat !== null && frame.passed.includes(seat);
  const min = legal?.bid?.min ?? (frame.leader === BANK ? ctx.r.auction.openingBid : frame.high + ctx.r.auction.increment);
  const pending = frame.bidders.filter((b) => b !== frame.leader && !frame.passed.includes(b));
  const customWhy = custom ? whyNot(ctx, obs, seat, { t: 'bid', amount: Number(custom) }) : t('auction.typeAmount', { min: money(min) });
  return (
    <div className="decision auction" aria-live="polite">
      <h2>{t('auction.title', { item: itemName(ctx, frame.item) })}</h2>
      {isBidder && <Coach id="auction" />}
      <p className="high">{frame.leader === BANK ? t('auction.none', { min: money(min) }) : t('auction.high', { amount: money(frame.high), name: seatName(obs, frame.leader) })}</p>
      <p className="hint">{t('auction.help')}</p>
      {isBidder && seat !== null && <p>{t('auction.yourCash', { cash: money(obs.players[seat]!.cash) })}</p>}
      {leading && <p className="good">{t('auction.leading')}</p>}
      {passed && !leading && <p>{t('auction.passed')}</p>}
      {isBidder && !leading && (
        <>
          <div className="row">
            {[0, 9, 49].map((step, k) => (
              <ActButton
                key={step}
                label={frame.leader === BANK ? t('act.bid', { amount: money(min + step) }) : `${t('act.bid', { amount: money(min + step) })} (${t('auction.raiseBy', { step: money(min + step - frame.high) })})`}
                action={{ t: 'bid', amount: min + step }}
                props={props}
                primary={k === 0}
                hotkey={String(k + 1)}
              />
            ))}
            {!passed && <ActButton label={t('act.pass')} action={{ t: 'pass' }} props={props} hotkey="P" />}
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              const v = Number(custom);
              if (Number.isInteger(v)) props.act({ t: 'bid', amount: v });
            }}
          >
            <label>
              {t('auction.custom')}
              <input inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value.replace(/\D/g, ''))} aria-describedby="custom-why" />
            </label>
            <span className="act">
              <button type="submit" disabled={customWhy !== null}>
                {t('act.bid', { amount: custom ? money(Number(custom)) : '' })}
              </button>
              {customWhy && (
                <span className="why" id="custom-why">
                  {customWhy}
                </span>
              )}
            </span>
          </form>
          {!passed && props.setAutoPass && (
            <label className="autopass">
              <input type="checkbox" checked={props.autoPass === auctionKey(obs)} onChange={(e) => props.setAutoPass!(e.target.checked ? auctionKey(obs) : null)} /> {t('auction.autoPass')}
            </label>
          )}
          {seat !== null && obs.players[seat]!.cash < min + 50 && <RaiseCash {...props} />}
        </>
      )}
      {!isBidder && <p>{t('turn.waitingFor', { name: pending.map((s) => seatName(obs, s)).join(', ') })}</p>}
    </div>
  );
}

function DebtPanel(props: PanelProps & { frame: Extract<PublicFrame, { k: 'debt' }> }): ReactElement {
  const { ctx, obs, seat, frame, legal } = props;
  const me = obs.players[seat!]!;
  const need = Math.max(0, frame.amount - me.cash);
  const creditor = frame.creditor === BANK ? t('debt.bank') : seatName(obs, frame.creditor);
  const maxRaise = useMemo(() => liquidationValue(ctx, determinize(ctx.b, obs, new Rng('debt')), seat!), [ctx, obs, seat]);
  // Suggest mortgages of deeds outside built sets first, then building sales.
  const steps: { label: string; action: Action; gain: number }[] = [];
  if (legal) {
    for (const i of legal.mortgage) steps.push({ label: `${t('act.mortgage')} ${spaceName(ctx, i)}`, action: { t: 'mortgage', space: i }, gain: propertyDef(ctx.b, i).mortgage });
    for (const i of legal.sell) steps.push({ label: `${t('act.sell')} ${spaceName(ctx, i)}`, action: { t: 'sell', space: i }, gain: (propertyDef(ctx.b, i) as StreetDef).houseCost / 2 });
    for (const g of legal.sellGroups) {
      const name = ctx.b.config.groups.find((x) => x.id === g.group)?.name ?? g.group;
      steps.push({ label: `${t('act.sellSet')}: ${name}`, action: { t: 'sellGroup', group: g.group, levels: new Array<number>(g.size).fill(0) }, gain: 0 });
    }
  }
  steps.sort((a, b) => a.gain - b.gain);
  return (
    <div className="decision debt" role="region" aria-label={t('debt.title', { amount: money(frame.amount), creditor })}>
      <h2>{t('debt.title', { amount: money(frame.amount), creditor })}</h2>
      <Coach id="debt" />
      <p>
        {t('debt.cash', { cash: money(me.cash) })} · {t('debt.need', { need: money(need) })}
      </p>
      <p>{t('debt.maxRaise', { max: money(maxRaise) })}</p>
      {maxRaise < frame.amount && <p className="warn">{t('debt.cannot')}</p>}
      <div className="row">
        <ActButton label={t('act.payDebt', { amount: money(frame.amount) })} action={{ t: 'payDebt' }} props={props} primary />
      </div>
      {need > 0 && steps.length > 0 && (
        <>
          <h3>{t('debt.steps')}</h3>
          <ul className="steps">
            {steps.slice(0, 8).map((s) => (
              <li key={JSON.stringify(s.action)}>
                <ActButton label={s.gain ? `${s.label} (+${money(s.gain)})` : s.label} action={s.action} props={props} />
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="row">
        <TradeButton {...props} />
      </div>
      {maxRaise < frame.amount && (
        <>
          <p className="hint">{t('debt.bankruptNote', { creditor })}</p>
          <ActButton label={t('act.bankrupt')} action={{ t: 'bankrupt' }} props={props} />
        </>
      )}
    </div>
  );
}

function ShortagePanel(props: PanelProps & { frame: Extract<PublicFrame, { k: 'shortage' }> }): ReactElement {
  const { obs, seat, frame, legal } = props;
  const range = legal?.declare;
  const available = frame.type === 'house' ? obs.bank.houses : obs.bank.hotels;
  return (
    <div className="decision">
      <h2>{t(frame.type === 'house' ? 'shortage.title' : 'shortage.titleHotel')}</h2>
      {range && <Coach id="shortage" />}
      <p>{t('shortage.body', { available })}</p>
      {range && seat !== null ? (
        <div className="row">
          {/* The smallest few counts plus the most you could use, so the full demand is one click. */}
          {[...new Set([...Array.from({ length: Math.min(4, range.max - range.min + 1) }, (_, k) => range.min + k), range.max])].map((c) => (
            <ActButton key={c} label={t('shortage.declare', { count: c })} action={{ t: 'declare', count: c }} props={props} />
          ))}
        </div>
      ) : (
        <p>{t('shortage.waiting')}</p>
      )}
    </div>
  );
}

function PlacePanel(props: PanelProps & { type: 'house' | 'hotel' }): ReactElement {
  const { ctx, legal, type } = props;
  return (
    <div className="decision">
      <h2>{t('place.title', { type })}</h2>
      <p>{t('place.body', { type })}</p>
      <div className="row">
        {(legal?.place ?? []).map((i) => (
          <ActButton key={i} label={spaceName(ctx, i)} action={{ t: 'place', space: i }} props={props} />
        ))}
      </div>
    </div>
  );
}

function FeePanel(props: PanelProps & { spaces: number[] }): ReactElement {
  const { ctx, spaces } = props;
  const i = spaces[0]!;
  const def = propertyDef(ctx.b, i);
  const fee = Math.ceil(def.mortgage * ctx.r.mortgage.transferFeeRate);
  return (
    <div className="decision">
      <h2>{t('fee.title')}</h2>
      <p>{t('fee.body', { name: def.name, lift: money(def.unmortgage), fee: money(fee) })}</p>
      <div className="row">
        <ActButton label={t('fee.lift')} action={{ t: 'feeChoice', space: i, unmortgage: true }} props={props} />
        <ActButton label={t('fee.keep')} action={{ t: 'feeChoice', space: i, unmortgage: false }} props={props} primary />
      </div>
    </div>
  );
}
