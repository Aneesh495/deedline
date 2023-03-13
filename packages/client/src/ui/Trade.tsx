// Deal builder and offer inbox. The builder shows both sides side by side,
// marks deeds that cannot move (built sets) with the reason, previews the
// exact summary, and asks for explicit confirmation before sending. The
// inbox shows each incoming offer as a plain-language summary with accept,
// decline and counter.

import { useState } from 'react';
import type { ReactElement } from 'react';
import type { Action, CardId, Observation, Seat, TradeOffer, TradeSide } from '@deedline/engine';
import { money, t } from '../i18n/index.ts';
import { seatName, spaceName, whyNot } from '../game/explain.ts';
import type { PanelProps } from './DecisionPanel.tsx';
import { Coach } from './Coach.tsx';

function sideText(p: PanelProps, side: TradeSide): string {
  const parts: string[] = [];
  if (side.cash) parts.push(money(side.cash));
  for (const i of side.spaces) parts.push(`${spaceName(p.ctx, i)}${p.obs.props[i]!.mortgaged ? ' (mortgaged)' : ''}`);
  for (const card of side.cards) parts.push(cardName(p, card));
  return parts.length ? parts.join(', ') : t('trade.nothing');
}

function DeedPicker({ p, owner, picked, toggle }: { p: PanelProps; owner: Seat; picked: number[]; toggle: (i: number) => void }): ReactElement {
  const { ctx, obs } = p;
  const deeds = ctx.b.properties.filter((i) => obs.props[i]!.owner === owner);
  return (
    <ul className="picker">
      {deeds.map((i) => {
        const def = ctx.b.config.spaces[i]!;
        const built = def.kind === 'street' && ctx.b.groupStreets.get(def.group)!.some((j) => obs.props[j]!.level > 0);
        const color = def.kind === 'street' ? ctx.b.config.groups.find((g) => g.id === def.group)?.color : '#888';
        return (
          <li key={i}>
            <label className={built ? 'disabled' : ''} title={built ? t('trade.built') : ''}>
              <input type="checkbox" checked={picked.includes(i)} disabled={built} onChange={() => toggle(i)} />
              <span className="swatch" style={{ background: color }} />
              {def.name}
              {obs.props[i]!.mortgaged ? ' (M)' : ''}
              {built && <span className="why">{t('trade.built')}</span>}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

function cardName(p: PanelProps, id: CardId): string {
  const card = p.ctx.b.cards.get(id);
  return card ? t('trade.card', { deck: p.ctx.b.config.decks[card.deck].name }) : id;
}

function CardPicker({ p, cards, picked, select }: { p: PanelProps; cards: CardId[]; picked: CardId[]; select: (ids: CardId[]) => void }): ReactElement | null {
  if (!cards.length) return null;
  return (
    <fieldset>
      <legend>{t('trade.cards')}</legend>
      {cards.map((card) => (
        <label key={card}>
          <input type="checkbox" checked={picked.includes(card)} onChange={(event) => select(event.target.checked ? [...picked, card] : picked.filter((id) => id !== card))} />
          {cardName(p, card)}
        </label>
      ))}
    </fieldset>
  );
}

export function TradeBuilder({ props, onClose, counter }: { props: PanelProps; onClose: () => void; counter?: TradeOffer }): ReactElement {
  const { obs, seat } = props;
  const others = obs.players.filter((x) => !x.bankrupt && x.seat !== seat);
  const [to, setTo] = useState<Seat>(counter ? counter.from : (others[0]?.seat ?? 0));
  const [give, setGive] = useState<number[]>(counter ? counter.take.spaces : []);
  const [take, setTake] = useState<number[]>(counter ? counter.give.spaces : []);
  const [giveCash, setGiveCash] = useState(counter ? counter.take.cash : 0);
  const [takeCash, setTakeCash] = useState(counter ? counter.give.cash : 0);
  const [giveCards, setGiveCards] = useState<CardId[]>(counter?.take.cards ?? []);
  const [takeCards, setTakeCards] = useState<CardId[]>(counter?.give.cards ?? []);
  const [confirming, setConfirming] = useState(false);
  if (seat === null) return <div />;
  const me = obs.players[seat]!;
  const them = obs.players[to];
  const tog = (list: number[], set: (x: number[]) => void) => (i: number) => set(list.includes(i) ? list.filter((x) => x !== i) : [...list, i]);
  const action: Action = {
    t: 'propose',
    to,
    give: { cash: giveCash, spaces: give, cards: giveCards },
    take: { cash: takeCash, spaces: take, cards: takeCards },
    ...(counter ? { counterTo: counter.id } : {}),
  };
  const reason = whyNot(props.ctx, obs, seat, action);
  const mortgagedInvolved = [...give, ...take].some((i) => obs.props[i]!.mortgaged);
  return (
    <div className="sheet trade" role="dialog" aria-label={t('trade.title')}>
      <div className="sheet-head">
        <h2>{t('trade.title')}</h2>
        <button type="button" onClick={onClose} aria-label={t('common.close')}>
          ×
        </button>
      </div>
      <Coach id="trade" />
      <label>
        {t('trade.with')}{' '}
        <select value={to} onChange={(e) => { setTo(Number(e.target.value)); setTake([]); setTakeCards([]); }} disabled={!!counter}>
          {others.map((o) => (
            <option key={o.seat} value={o.seat}>
              {seatName(obs, o.seat)} ({money(o.cash)})
            </option>
          ))}
        </select>
      </label>
      <div className="trade-sides">
        <section>
          <h3>{t('trade.give')}</h3>
          <DeedPicker p={props} owner={seat} picked={give} toggle={tog(give, setGive)} />
          <label>
            {t('trade.cash')}
            <input type="range" min={0} max={me.cash} step={5} value={giveCash} onChange={(e) => setGiveCash(Number(e.target.value))} />
            <input inputMode="numeric" value={giveCash} onChange={(e) => setGiveCash(Math.min(me.cash, Number(e.target.value.replace(/\D/g, '')) || 0))} aria-label={t('trade.give') + ' ' + t('trade.cash')} />
          </label>
          <CardPicker p={props} cards={me.cards} picked={giveCards} select={setGiveCards} />
        </section>
        <section>
          <h3>{t('trade.get')}</h3>
          <DeedPicker p={props} owner={to} picked={take} toggle={tog(take, setTake)} />
          <label>
            {t('trade.cash')}
            <input type="range" min={0} max={them?.cash ?? 0} step={5} value={takeCash} onChange={(e) => setTakeCash(Number(e.target.value))} />
            <input inputMode="numeric" value={takeCash} onChange={(e) => setTakeCash(Math.min(them?.cash ?? 0, Number(e.target.value.replace(/\D/g, '')) || 0))} aria-label={t('trade.get') + ' ' + t('trade.cash')} />
          </label>
          <CardPicker p={props} cards={them?.cards ?? []} picked={takeCards} select={setTakeCards} />
        </section>
      </div>
      <div className="summary" aria-live="polite">
        <h3>{t('trade.summary')}</h3>
        <p>
          {t('trade.give')}: {sideText(props, action.give)}
          <br />
          {t('trade.get')}: {sideText(props, action.take)}
        </p>
        {mortgagedInvolved && <p className="hint">{t('trade.mortgagedNote')}</p>}
        {reason && <p className="why">{reason}</p>}
      </div>
      {!confirming ? (
        <button type="button" className="primary" disabled={reason !== null} onClick={() => setConfirming(true)}>
          {t('trade.send')}
        </button>
      ) : (
        <div className="row confirm">
          <span>{t('trade.confirm')}</span>
          <button type="button" className="primary" onClick={() => { props.act(action); onClose(); }}>
            {t('common.ok')}
          </button>
          <button type="button" onClick={() => setConfirming(false)}>
            {t('common.cancel')}
          </button>
        </div>
      )}
    </div>
  );
}

export function OfferInbox({ props, onCounter }: { props: PanelProps; onCounter: (o: TradeOffer) => void }): ReactElement | null {
  const { obs, seat } = props;
  const [confirming, setConfirming] = useState<number | null>(null);
  if (seat === null || !obs.offers.length) return null;
  return (
    <div className="offers" aria-live="polite">
      {obs.offers.map((o) => {
        const incoming = o.to === seat;
        // From the recipient's point of view: they give what the proposer takes.
        const give = incoming ? o.take : o.give;
        const get = incoming ? o.give : o.take;
        return (
          <div key={o.id} className={`offer ${incoming ? 'in' : 'out'}`}>
            <strong>{incoming ? t('trade.inbox', { name: seatName(obs, o.from) }) : t('trade.pending', { name: seatName(obs, o.to) })}</strong>
            <p>
              {t('trade.give')}: {sideText(props, give)}
              <br />
              {t('trade.get')}: {sideText(props, get)}
            </p>
            {incoming ? (
              confirming === o.id ? (
                <div className="row confirm">
                  <span>{t('trade.acceptConfirm', { give: sideText(props, give), get: sideText(props, get) })}</span>
                  <button type="button" className="primary" onClick={() => props.act({ t: 'respond', offer: o.id, accept: true })}>
                    {t('common.ok')}
                  </button>
                  <button type="button" onClick={() => setConfirming(null)}>
                    {t('common.cancel')}
                  </button>
                </div>
              ) : (
                <div className="row">
                  <button type="button" className="primary" disabled={!props.legal?.acceptable.includes(o.id)} onClick={() => setConfirming(o.id)}>
                    {t('trade.accept')}
                  </button>
                  <button type="button" onClick={() => props.act({ t: 'respond', offer: o.id, accept: false })}>
                    {t('trade.decline')}
                  </button>
                  <button type="button" onClick={() => onCounter(o)} disabled={!props.legal?.canPropose}>
                    {t('trade.counter')}
                  </button>
                </div>
              )
            ) : (
              <button type="button" onClick={() => props.act({ t: 'cancelOffer', offer: o.id })}>
                {t('trade.cancel')}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function offersFor(obs: Observation, seat: Seat | null): TradeOffer[] {
  return seat === null ? [] : obs.offers.filter((o) => o.to === seat);
}
