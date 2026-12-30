import type { GameEvent, GameState, JournalEntry, JournalHeader } from '@deedline/engine';
import { ENGINE_VERSION, apply, builtinBoard, cloneState, isOver, makeContext, newGame, replayJournal, ruleProfile, verifyCommitment } from '@deedline/engine';

export interface ReplayData {
  header: JournalHeader;
  entries: JournalEntry[];
  reveal: { seed: string; salt: string };
  board: string;
  rules: string;
}

const HISTORY_STEPS = 30;
const CHECKPOINT_BUDGET = 256;

export function prepareReplay(data: ReplayData) {
  // Seeking must use exactly the journal audited at construction, even if
  // the caller later edits or replaces the imported document.
  const { header, entries, reveal, board: boardId, rules: rulesId } = structuredClone(data);
  if (header.engineVersion !== ENGINE_VERSION) throw new Error('This replay uses a different game engine version.');
  if (!verifyCommitment(header, reveal.seed, reveal.salt)) throw new Error('The replay seed does not match its commitment.');

  const board = builtinBoard(boardId);
  const rules = ruleProfile(rulesId);
  const ctx = makeContext(board, rules);
  const initial = newGame(ctx, { seats: header.seats, seed: reveal.seed, options: header.options });
  const stride = Math.max(16, Math.ceil(entries.length / CHECKPOINT_BUDGET));
  const snapshots = [initial];

  const final = replayJournal(board, rules, header, reveal.seed, entries, {
    onStep(entry, _events, state) {
      if (!entry.h) throw new Error(`Replay command ${entry.n} is missing its state hash.`);
      if (entry.n % stride === 0) snapshots.push(cloneState(state));
    },
  });
  if (!isOver(final)) throw new Error('The replay ends before the game finishes.');

  function seek(wanted: number): { step: number; state: GameState; events: GameEvent[] } {
    const step = Number.isFinite(wanted) ? Math.max(0, Math.min(Math.floor(wanted), entries.length)) : 0;
    const historyStart = Math.max(0, step - HISTORY_STEPS);
    const checkpoint = Math.floor(historyStart / stride);
    const state = cloneState(snapshots[checkpoint]!);
    const events: GameEvent[] = [];
    for (let i = checkpoint * stride; i < step; i++) {
      const entry = entries[i]!;
      const changes = apply(ctx, state, entry.seat, entry.a);
      if (i >= historyStart) events.push(...changes);
    }
    return { step, state, events };
  }

  return { ctx, seek, total: entries.length };
}
