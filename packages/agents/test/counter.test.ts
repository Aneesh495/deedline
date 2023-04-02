import { describe, expect, it } from 'vitest';
import { Rng, apply, checkInvariants, legalSet, observe } from '@deedline/engine';
import { ctx, giveCard, idx, own, playing, rollWith } from '../../engine/test/helpers.ts';
import { DEFAULT_NEGOTIATION, HeuristicAgent, LearnedAgent, TUNED_HEURISTIC, cashCounter, safeOfferReply } from '../src/index.ts';

function offered() {
  const state = playing(3);
  const deed = idx('kelp-row');
  own(state, 0, ['kelp-row']);
  giveCard(state, 0, 'C05');
  apply(ctx, state, 0, {
    t: 'propose', to: 1,
    give: { cash: 0, spaces: [deed], cards: ['C05'] },
    take: { cash: 500, spaces: [], cards: [] },
  });
  const offer = state.offers[0]!;
  return { state, offer, deed, obs: observe(state, 1) };
}

describe('cash counteroffers', () => {
  it('keeps actual assets and changes only cash until both thresholds clear', () => {
    const { state, offer, deed, obs } = offered();
    const evaluate = (_obs: unknown, _from: unknown, _to: unknown, give: { cash: number }, take: { cash: number }) => {
      const amount = give.cash - take.cash;
      return { ours: 100 - amount, theirs: amount - 20 };
    };
    const reply = cashCounter(obs, offer, evaluate, DEFAULT_NEGOTIATION, 100, 30);
    expect(reply).toEqual({
      t: 'propose', to: 0, counterTo: offer.id,
      give: { cash: 71, spaces: [], cards: [] },
      take: { cash: 0, spaces: [deed], cards: ['C05'] },
    });
    expect(cashCounter(obs, offer, evaluate, DEFAULT_NEGOTIATION, 100, 60)).toBeNull();
    expect(safeOfferReply(ctx, state, offer, reply)).toEqual(reply);
    expect(safeOfferReply(ctx, state, offer, { ...reply!, counterTo: offer.id + 99 })).toEqual({ t: 'respond', offer: offer.id, accept: false });

    apply(ctx, state, offer.to, reply!);
    expect(state.props[deed]!.owner).toBe(0);
    expect(cashCounter(observe(state, 0), state.offers[0]!, evaluate, DEFAULT_NEGOTIATION, 100, 0)).toBeNull();
    apply(ctx, state, 0, { t: 'respond', offer: state.offers[0]!.id, accept: true });
    expect(state.props[deed]!.owner).toBe(1);
    expect(state.players[1]!.cards).toEqual(['C05']);
    expect(state.players[1]!.cash).toBe(1429);
    expect(checkInvariants(ctx, state)).toEqual([]);
  });

  it('uses a learned valuation for counters while leaving frozen agent defaults intact', () => {
    const { state, obs, deed, offer } = offered();
    const model = {
      id: 'test-valuation',
      probs: (_econ: unknown, view: typeof obs) => {
        if (view.props[deed]!.owner !== 1) return [0.4, 0.3, 0.3];
        const spent = 1500 - view.players[1]!.cash;
        const cashEffect = Math.min(0.2, Math.max(-0.2, spent / 1000));
        return [0.5 - cashEffect, 0.22, 0.28 + cashEffect];
      },
      lastFeatures: () => new Float32Array(),
    };
    const d = { ctx, obs, legal: legalSet(ctx, state, 1), seat: 1, rng: new Rng('counter') };
    const enabled = new LearnedAgent('new-policy', model, { cashCounters: true, modelOpponents: false });
    const original = new LearnedAgent('frozen-policy', model);
    const result = enabled.act(d);
    expect(result?.t).toBe('propose');
    expect(safeOfferReply(ctx, state, offer, result)).toEqual(result);
    expect(original.act(d)).toEqual({ t: 'respond', offer: offer.id, accept: false });
  });
});

it('keeps the tuned decision until two seats remain, then evaluates learned candidates', () => {
  const rng = new Rng('heads-up-switch');
  let queries = 0;
  const model = {
    id: 'test',
    probs: () => { queries++; return [0.4, 0.6]; },
    lastFeatures: () => new Float32Array(),
  };
  const learned = new LearnedAgent('late-model', model, { headsUpOnly: true });
  const tuned = new HeuristicAgent('tuned', TUNED_HEURISTIC);
  function purchase(players: number) {
    const state = playing(players);
    rollWith(state, [1, 2]);
    return { ctx, obs: observe(state, 0), legal: legalSet(ctx, state, 0), seat: 0, rng };
  }
  const multiplayer = purchase(4);
  expect(multiplayer.legal.frame).toBe('buy');
  expect(learned.act(multiplayer)).toEqual(tuned.act(multiplayer));
  expect(queries).toBe(0);
  const headsUp = purchase(2);
  expect(headsUp.legal.frame).toBe('buy');
  expect(learned.act(headsUp)).not.toBeNull();
  expect(queries).toBeGreaterThan(0);
});
