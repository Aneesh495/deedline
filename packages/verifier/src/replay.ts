// Bounded replay of recorded games with the engine from the trusted source
// checkout, audited by the oracle's independent ledger reconstruction.

import type { Action, BoardConfig, GameState, JournalEntry, JournalHeader, RuleProfile } from '@deedline/engine';
import { apply, builtinBoard, checkInvariants, makeContext, newGame, observe, ruleProfile, stateHash, verifyCommitment } from '@deedline/engine';
import { LedgerAuditor } from '@deedline/oracle';
import type { RawRecord } from './recompute.ts';

export interface ReplayOutcome {
  ok: boolean;
  problems: string[];
  commands: number;
  rentChecks: number;
  state: GameState | null;
}

const MAX_REPLAY_COMMANDS = 500_000;

/** Re-execute a game record's command list from its seed and compare every claimed outcome. */
export function replayRecord(r: RawRecord, cashDelta: number[] | null, turnCap: number | null): ReplayOutcome {
  const problems: string[] = [];
  let board: BoardConfig;
  let rules: RuleProfile;
  try {
    board = builtinBoard(r.board);
    rules = ruleProfile(r.rules);
  } catch (e) {
    return { ok: false, problems: [`unknown board or rules: ${(e as Error).message}`], commands: 0, rentChecks: 0, state: null };
  }
  if (!Array.isArray(r.actions)) return { ok: false, problems: ['record has no command list'], commands: 0, rentChecks: 0, state: null };
  if (r.actions.length > MAX_REPLAY_COMMANDS) return { ok: false, problems: ['command list too long'], commands: 0, rentChecks: 0, state: null };
  const ctx = makeContext(board, rules);
  const s = newGame(ctx, { seats: r.seats.map((x) => ({ name: `${x.agent}#${x.seat}` })), seed: r.seed, options: { turnCap } });
  // Handicap setups shift starting cash against the bank, exactly as the harness does.
  cashDelta?.forEach((d, i) => {
    const p = s.players[i];
    if (!p || !d) return;
    const delta = Math.max(-p.cash, Math.trunc(d));
    p.cash += delta;
    if (delta > 0) s.bank.paidOut += delta;
    else s.bank.received -= delta;
  });
  const audit = new LedgerAuditor(board, rules, r.seats.length);
  if (cashDelta) audit.cash = s.players.map((p) => p.cash);
  if (cashDelta) {
    audit.paidOut = s.bank.paidOut;
    audit.received = s.bank.received;
  }
  let n = 0;
  for (const x of r.actions) {
    try {
      audit.step(apply(ctx, s, x.seat, x.a as Action));
    } catch (e) {
      problems.push(`command ${n} (${JSON.stringify(x.a)}) rejected on replay: ${(e as Error).message}`);
      return { ok: false, problems, commands: n, rentChecks: audit.rentChecks, state: s };
    }
    n++;
  }
  if (stateHash(s) !== r.finalHash) problems.push(`final state hash ${stateHash(s)} != recorded ${r.finalHash}`);
  if (s.status !== r.status) problems.push(`status ${s.status} != recorded ${r.status}`);
  if (s.winner !== r.winner) problems.push(`winner ${s.winner} != recorded ${r.winner}`);
  if (s.turn !== r.turns) problems.push(`turns ${s.turn} != recorded ${r.turns}`);
  s.players.forEach((p, i) => p.cash !== r.finalCash[i] && problems.push(`seat ${i} cash ${p.cash} != recorded ${r.finalCash[i]}`));
  if (JSON.stringify(s.eliminated) !== JSON.stringify(r.eliminated)) problems.push('elimination order differs');
  for (const d of audit.compare(s)) problems.push(`ledger audit: ${d}`);
  for (const d of checkInvariants(ctx, s)) problems.push(`invariant: ${d}`);
  return { ok: problems.length === 0, problems, commands: n, rentChecks: audit.rentChecks, state: s };
}

export interface WalkthroughEvidence {
  schema: 'deedline.walkthrough/1';
  roomId: string;
  privacy: 'invite' | 'open';
  inviteRejectedWithoutCode: boolean;
  board: string;
  rules: string;
  header: JournalHeader;
  entries: JournalEntry[];
  reveal: { seed: string; salt: string };
  /** Final ledger as reported by the client screen and the server. */
  claims: { winner: number | null; cash: number[]; bankHouses: number; bankHotels: number; paidOut: number; received: number };
  /** Server-to-client state messages captured by each browser, by viewer seat (-1 spectator). */
  messages: { viewer: number; seq: number; obs: Record<string, unknown> }[];
  screenshots: string[];
}

export interface WalkthroughOutcome {
  ok: boolean;
  problems: string[];
  milestones: Record<string, boolean>;
}

/** Replay the live room trace and check milestones, ledger, privacy and commitment. */
export function verifyWalkthrough(w: WalkthroughEvidence): WalkthroughOutcome {
  const problems: string[] = [];
  if (w.schema !== 'deedline.walkthrough/1') return { ok: false, problems: ['walkthrough schema'], milestones: {} };
  const board = builtinBoard(w.board);
  const rules = ruleProfile(w.rules);
  const ctx = makeContext(board, rules);
  if (!verifyCommitment(w.header, w.reveal.seed, w.reveal.salt)) problems.push('seed commitment does not match the revealed seed');
  const s = newGame(ctx, { seats: w.header.seats, seed: w.reveal.seed, options: w.header.options });
  const audit = new LedgerAuditor(board, rules, w.header.seats.length);
  const ms: Record<string, boolean> = {
    inviteOnly: w.privacy === 'invite' && w.inviteRejectedWithoutCode,
    bidOnDeclined: false,
    houseShortage: false,
    shortageAuction: false,
    mortgagedTrade: false,
    creditorBankruptcy: false,
    finished: false,
  };
  const msgsBySeq = new Map<number, WalkthroughEvidence['messages']>();
  for (const m of w.messages) msgsBySeq.set(m.seq, [...(msgsBySeq.get(m.seq) ?? []), m]);
  const checkMsgs = (seq: number) => {
    for (const m of msgsBySeq.get(seq) ?? []) {
      const raw = JSON.stringify(m.obs);
      if (raw.includes('"rng"')) problems.push(`message at seq ${seq} for viewer ${m.viewer} contains the generator state`);
      const decks = m.obs.decks as Record<string, Record<string, unknown>> | undefined;
      for (const d of ['fortune', 'commons']) if (decks?.[d] && 'queue' in decks[d]!) problems.push(`message at seq ${seq} exposes the ${d} deck order`);
      const expected = JSON.stringify(observe(s, m.viewer));
      if (raw !== expected) problems.push(`message at seq ${seq} for viewer ${m.viewer} differs from the seat projection`);
    }
  };
  checkMsgs(0);
  let auctionDeclined = false;
  let n = 0;
  for (const e of w.entries) {
    let ev;
    const before = JSON.parse(JSON.stringify(s.props)) as GameState['props'];
    try {
      ev = apply(ctx, s, e.seat, e.a);
    } catch (err) {
      problems.push(`journal entry ${n} rejected: ${(err as Error).message}`);
      break;
    }
    audit.step(ev);
    if (e.n !== s.seq) problems.push(`journal entry ${n} sequence ${e.n} != ${s.seq}`);
    if (e.h !== undefined && e.h !== stateHash(s)) problems.push(`journal entry ${n} hash mismatch`);
    for (const x of ev) {
      if (x.e === 'auctionStart' && x.reason === 'declined') auctionDeclined = true;
      if (x.e === 'bid' && auctionDeclined) ms.bidOnDeclined = true;
      if (x.e === 'auctionEnd') auctionDeclined = false;
      if (x.e === 'shortage' && x.type === 'house') ms.houseShortage = true;
      if (x.e === 'auctionStart' && x.reason === 'shortage') ms.shortageAuction = true;
      if (x.e === 'trade' && [...x.give.spaces, ...x.take.spaces].some((i) => before[i]?.mortgaged)) ms.mortgagedTrade = true;
      if (x.e === 'bankrupt' && x.creditor >= 0) ms.creditorBankruptcy = true;
      if (x.e === 'gameOver') ms.finished = true;
    }
    checkMsgs(s.seq);
    n++;
  }
  for (const d of audit.compare(s)) problems.push(`ledger audit: ${d}`);
  for (const d of checkInvariants(ctx, s)) problems.push(`invariant: ${d}`);
  const c = w.claims;
  if (c.winner !== s.winner) problems.push(`claimed winner ${c.winner} != replayed ${s.winner}`);
  s.players.forEach((p, i) => c.cash[i] !== p.cash && problems.push(`claimed cash for seat ${i} ${c.cash[i]} != replayed ${p.cash}`));
  if (c.bankHouses !== s.bank.houses || c.bankHotels !== s.bank.hotels) problems.push(`claimed bank stock ${c.bankHouses}/${c.bankHotels} != replayed ${s.bank.houses}/${s.bank.hotels}`);
  if (c.paidOut !== s.bank.paidOut || c.received !== s.bank.received) problems.push('claimed bank totals differ from replay');
  for (const [k, v] of Object.entries(ms)) if (!v) problems.push(`walkthrough milestone missing: ${k}`);
  return { ok: problems.length === 0, problems, milestones: ms };
}
