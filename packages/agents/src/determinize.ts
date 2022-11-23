// Observation-consistent sampling of full game states.
//
// Search and afterstate evaluation need a complete GameState to run the
// engine on. This module builds one from a seat observation only: the
// unseen block of each deck is filled with a random permutation of the
// cards that are neither held nor in the publicly known tail, the random
// generator gets a fresh state from the agent's own generator, and private
// information the seat cannot see (other players' offers, sealed shortage
// counts) is replaced by neutral values. The true hidden future is never
// read, which is what makes bot decisions invariant to it.

import type { BoardIndex, CardId, DeckId, Frame, GameState, Observation, PublicFrame, Rng } from '@deedline/engine';
import { ENGINE_VERSION, allCardIds } from '@deedline/engine';

function unseenCards(b: BoardIndex, obs: Observation, deck: DeckId): CardId[] {
  const known = new Set<CardId>(obs.decks[deck].knownTail);
  for (const p of obs.players) for (const c of p.cards) known.add(c);
  return allCardIds(b, deck).filter((c) => !known.has(c));
}

function privateFrame(f: PublicFrame): Frame {
  if (f.k === 'shortage') {
    // Sealed answers of other players are unknown; treat answered ones as 0.
    return {
      k: 'shortage',
      type: f.type,
      requester: f.requester,
      space: f.space,
      eligible: f.eligible.slice(),
      declared: f.answered.map((a) => (a ? 0 : null)),
    };
  }
  return JSON.parse(JSON.stringify(f)) as Frame;
}

export function determinize(b: BoardIndex, obs: Observation, rng: Rng): GameState {
  const decks = {} as GameState['decks'];
  for (const d of ['fortune', 'commons'] as DeckId[]) {
    const pub = obs.decks[d];
    const pool = rng.shuffle(unseenCards(b, obs, d));
    if (pool.length !== pub.unseen) {
      throw new Error(`determinize: deck ${d} has ${pool.length} candidate unseen cards but ${pub.unseen} slots`);
    }
    decks[d] = { queue: [...pool, ...pub.knownTail], unseen: pub.unseen };
  }
  return {
    schema: 'deedline.state/1',
    engineVersion: ENGINE_VERSION,
    rulesId: obs.rulesId,
    rulesVersion: obs.rulesVersion,
    boardId: obs.boardId,
    boardVersion: obs.boardVersion,
    options: { ...obs.options },
    rng: [rng.u32() | 1, rng.u32(), rng.u32(), rng.u32()],
    seq: obs.seq,
    turn: obs.turn,
    status: obs.status,
    players: obs.players.map((p) => ({
      seat: p.seat,
      name: p.name,
      cash: p.cash,
      pos: p.pos,
      inJail: p.inJail,
      jailAttempts: p.jailAttempts,
      bankrupt: p.bankrupt,
      cards: p.cards.slice(),
      mgmt: p.mgmt,
      proposals: p.proposals,
    })),
    order: obs.order.slice(),
    active: obs.active,
    doubles: obs.doubles,
    lastDice: obs.lastDice ? [obs.lastDice[0], obs.lastDice[1]] : null,
    props: obs.props.map((p) => (p ? { ...p } : null)),
    bank: { ...obs.bank },
    decks,
    stack: obs.stack.map(privateFrame),
    offers: obs.offers.map((o) => JSON.parse(JSON.stringify(o))),
    nextOfferId: obs.nextOfferId,
    waivers: { house: [], hotel: [] },
    winner: obs.winner,
    eliminated: obs.eliminated.slice(),
  };
}
