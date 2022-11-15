// Differential tests: the engine against the independent oracle.
import { describe, expect, it } from 'vitest';
import {
  CLASSIC_2025,
  HARBOR,
  MERIDIAN,
  Rng,
  VARIANT_TRANSFER_FEE,
  apply,
  decisionSeats,
  enumerateActions,
  legalSet,
  makeContext,
  newGame,
  validate,
} from '@deedline/engine';
import type { Action, BoardConfig, RuleProfile } from '@deedline/engine';
import { LedgerAuditor, LegalityOracle, commandUniverse } from '../src/index.ts';

function randomProposal(s: ReturnType<typeof newGame>, seat: number, rng: Rng, nSpaces: number): Action {
  const to = rng.int(s.players.length);
  const pick = (owner: number) =>
    Array.from({ length: nSpaces }, (_, i) => i).filter((i) => s.props[i] && s.props[i]!.owner === owner && rng.float() < 0.25);
  return {
    t: 'propose',
    to,
    give: { cash: rng.float() < 0.5 ? rng.int(400) : 0, spaces: pick(seat), cards: s.players[seat]!.cards.filter(() => rng.float() < 0.5) },
    take: { cash: rng.float() < 0.3 ? rng.int(400) : 0, spaces: pick(to), cards: [] },
    counterTo: rng.float() < 0.1 && s.offers[0] ? s.offers[0].id : null,
  };
}

function run(board: BoardConfig, rules: RuleProfile, games: number, label: string) {
  const ctx = makeContext(board, rules);
  const oracle = new LegalityOracle(board, rules);
  let compared = 0;
  let accepted = 0;
  const disagreements: string[] = [];
  let auditProblems: string[] = [];
  let rentChecks = 0;
  for (let g = 0; g < games; g++) {
    const n = 2 + (g % 5);
    const s = newGame(ctx, { seats: Array.from({ length: n }, (_, i) => ({ name: `s${i}` })), seed: `${label}-${g}`, options: { turnCap: 250 } });
    const audit = new LedgerAuditor(board, rules, n);
    const rng = new Rng(`${label}-drv-${g}`);
    for (let step = 0; step < 6000 && (s.status === 'order' || s.status === 'playing'); step++) {
      // Compare on a sample of states to keep the test fast.
      if (step % 3 === 0) {
        const seat = rng.int(n);
        const cands = [...commandUniverse(s, seat, board.spaces.length), randomProposal(s, seat, rng, board.spaces.length)];
        for (const a of cands) {
          const e = validate(ctx, s, seat, a) === null;
          const o = oracle.legal(s, seat, a);
          compared++;
          if (e) accepted++;
          if (e !== o && disagreements.length < 10) {
            disagreements.push(`${label} g${g} step${step} seat${seat} ${JSON.stringify(a)} engine=${e} oracle=${o} (${oracle.check(s, seat, a)}) frame=${s.stack[s.stack.length - 1]?.k}`);
          }
        }
      }
      const pend = decisionSeats(s);
      let seat = pend[0]!;
      if (rng.float() < 0.08) seat = rng.int(n);
      let choices = enumerateActions(legalSet(ctx, s, seat));
      if (rng.float() < 0.04) {
        const prop = randomProposal(s, seat, rng, board.spaces.length);
        if (validate(ctx, s, seat, prop) === null) choices = [prop];
      }
      if (!choices.length || s.players[seat]!.bankrupt) {
        seat = pend[0]!;
        choices = enumerateActions(legalSet(ctx, s, seat));
      }
      const progress = choices.filter((a) => ['rollOrder', 'roll', 'endTurn', 'buy', 'decline', 'pass', 'payDebt', 'bankrupt', 'declare', 'place', 'feeChoice', 'payJailFine'].includes(a.t));
      const pool = progress.length && rng.float() < 0.8 ? progress : choices;
      const a = rng.pick(pool);
      audit.step(apply(ctx, s, seat, a));
      const diff = audit.compare(s);
      if (diff.length && auditProblems.length === 0) auditProblems = diff.map((d) => `${label} g${g} step${step}: ${d}`);
    }
    rentChecks += audit.report().rentChecks;
  }
  return { compared, accepted, disagreements, auditProblems, rentChecks };
}

describe('engine vs oracle', () => {
  it('agrees on legality and the audited ledger on the classic board', () => {
    const r = run(HARBOR, CLASSIC_2025, 30, 'classic');
    expect(r.disagreements).toEqual([]);
    expect(r.auditProblems).toEqual([]);
    expect(r.compared).toBeGreaterThan(100_000);
    expect(r.accepted).toBeGreaterThan(1000);
    expect(r.rentChecks).toBeGreaterThan(100);
  });

  it('agrees on the alternative board and the transfer-fee variant', () => {
    for (const [b, rp, label] of [
      [MERIDIAN, CLASSIC_2025, 'meridian'],
      [HARBOR, VARIANT_TRANSFER_FEE, 'variant'],
    ] as const) {
      const r = run(b, rp, 10, label);
      expect(r.disagreements).toEqual([]);
      expect(r.auditProblems).toEqual([]);
    }
  });
});
