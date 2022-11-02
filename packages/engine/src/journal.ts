// Journal, snapshots and deterministic replay.
//
// A game is reproduced from (board, rules, seats, options, seed) and the
// ordered list of accepted commands. Each entry may carry the state hash
// after the command, which lets a replay detect the first divergent step.
// Snapshots are canonical JSON of the full private state; they exist so a
// server can restart without replaying very long games, and every restore
// is checked against the hash recorded in the journal.

import type { BoardConfig } from './board.ts';
import { canonicalJson, fingerprint64 } from './hash.ts';
import { apply } from './machine.ts';
import type { RuleProfile } from './rules.ts';
import { seedCommitment } from './sha256.ts';
import type { EngineContext, SeatSetup } from './state.ts';
import { ENGINE_VERSION, makeContext, newGame } from './state.ts';
import type { Action, GameEvent, GameOptions, GameState, Seat } from './types.ts';

export const JOURNAL_SCHEMA = 'deedline.journal/1';
export const SNAPSHOT_SCHEMA = 'deedline.snapshot/1';

export interface JournalHeader {
  schema: typeof JOURNAL_SCHEMA;
  gameId: string;
  engineVersion: string;
  rules: { id: string; version: string };
  board: { id: string; version: string; hash: string };
  seats: SeatSetup[];
  options: GameOptions;
  /** SHA-256 commitment to the seed; the seed itself is revealed at the end. */
  commitment: string;
}

export interface JournalEntry {
  /** State sequence number after this command. */
  n: number;
  seat: Seat;
  a: Action;
  /** State hash after this command. */
  h?: string;
}

export interface Journal {
  header: JournalHeader;
  entries: JournalEntry[];
  reveal?: { seed: string; salt: string };
}

export function stateHash(s: GameState): string {
  return fingerprint64(canonicalJson(s));
}

export function makeHeader(ctx: EngineContext, gameId: string, seats: SeatSetup[], options: GameOptions, seed: string, salt: string): JournalHeader {
  return {
    schema: JOURNAL_SCHEMA,
    gameId,
    engineVersion: ENGINE_VERSION,
    rules: { id: ctx.r.id, version: ctx.r.version },
    board: { id: ctx.b.config.id, version: ctx.b.config.version, hash: ctx.b.hash },
    seats: seats.map((x) => ({ name: x.name })),
    options: { ...options },
    commitment: seedCommitment(seed, salt),
  };
}

export class ReplayError extends Error {
  readonly at: number;
  constructor(message: string, at: number) {
    super(message);
    this.name = 'ReplayError';
    this.at = at;
  }
}

export interface ReplayOptions {
  /** Check every recorded hash (default true). */
  verifyHashes?: boolean;
  /** Stop after this many entries. */
  stopAt?: number;
  /** Called after each entry with the events it produced. */
  onStep?: (entry: JournalEntry, events: GameEvent[], s: GameState) => void;
}

/**
 * Rebuild a game from its journal. Fails with ReplayError on the first
 * rejected command, sequence gap or hash mismatch, naming the entry index.
 */
export function replayJournal(
  board: BoardConfig,
  rules: RuleProfile,
  header: JournalHeader,
  seed: string,
  entries: JournalEntry[],
  opts: ReplayOptions = {},
): GameState {
  const ctx = makeContext(board, rules);
  if (header.schema !== JOURNAL_SCHEMA) throw new ReplayError(`unsupported journal schema ${header.schema}`, -1);
  if (header.rules.id !== rules.id || header.rules.version !== rules.version) throw new ReplayError('rules profile mismatch', -1);
  if (header.board.id !== board.id || header.board.version !== board.version || header.board.hash !== ctx.b.hash) {
    throw new ReplayError('board mismatch', -1);
  }
  const s = newGame(ctx, { seats: header.seats, seed, options: header.options });
  const verify = opts.verifyHashes ?? true;
  const limit = Math.min(entries.length, opts.stopAt ?? entries.length);
  for (let i = 0; i < limit; i++) {
    const e = entries[i]!;
    let events: GameEvent[];
    try {
      events = apply(ctx, s, e.seat, e.a);
    } catch (err) {
      throw new ReplayError(`entry ${i} rejected: ${(err as Error).message}`, i);
    }
    if (e.n !== s.seq) throw new ReplayError(`entry ${i} sequence ${e.n} != ${s.seq}`, i);
    if (verify && e.h !== undefined && e.h !== stateHash(s)) throw new ReplayError(`entry ${i} state hash mismatch`, i);
    opts.onStep?.(e, events, s);
  }
  return s;
}

export function verifyCommitment(header: JournalHeader, seed: string, salt: string): boolean {
  return seedCommitment(seed, salt) === header.commitment;
}

export interface Snapshot {
  schema: typeof SNAPSHOT_SCHEMA;
  hash: string;
  state: GameState;
}

export function makeSnapshot(s: GameState): string {
  const snap: Snapshot = { schema: SNAPSHOT_SCHEMA, hash: stateHash(s), state: s };
  return canonicalJson(snap);
}

const MAX_SNAPSHOT_BYTES = 4_000_000;

/** Parse and check a snapshot. Rejects oversized, malformed or tampered input. */
export function readSnapshot(text: string): GameState {
  if (typeof text !== 'string' || text.length > MAX_SNAPSHOT_BYTES) throw new Error('snapshot too large or not text');
  let snap: Snapshot;
  try {
    snap = JSON.parse(text) as Snapshot;
  } catch {
    throw new Error('snapshot is not valid JSON');
  }
  if (!snap || snap.schema !== SNAPSHOT_SCHEMA) throw new Error('unsupported snapshot schema');
  const s = migrateState(snap.state);
  if (stateHash(s) !== snap.hash) throw new Error('snapshot hash mismatch');
  return s;
}

/**
 * State schema migrations. Version 1 is current; the function exists so an
 * older snapshot is upgraded in one audited place rather than ad hoc.
 */
export function migrateState(raw: unknown): GameState {
  const s = raw as GameState;
  if (!s || typeof s !== 'object') throw new Error('snapshot state missing');
  if (s.schema !== 'deedline.state/1') throw new Error(`unknown state schema ${String((s as { schema?: unknown }).schema)}`);
  return s;
}

/** Restore from a snapshot, then apply journal entries recorded after it. */
export function restore(ctx: EngineContext, snapshotText: string, tail: JournalEntry[]): GameState {
  const s = readSnapshot(snapshotText);
  for (const e of tail) {
    if (e.n <= s.seq) continue;
    apply(ctx, s, e.seat, e.a);
    if (e.n !== s.seq) throw new ReplayError(`restore sequence ${e.n} != ${s.seq}`, e.n);
    if (e.h !== undefined && e.h !== stateHash(s)) throw new ReplayError(`restore hash mismatch at ${e.n}`, e.n);
  }
  return s;
}
