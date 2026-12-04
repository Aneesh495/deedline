// Independent recomputation of campaign endpoints from raw game rows.
//
// This file deliberately does not import the arena's summarizer or stats.
// The plan is expanded again from its JSON, win counts are taken from the
// raw records, and confidence bounds come from a separate bootstrap with its
// own generator. Agreement between this and the summarizer is evidence that
// neither has a bookkeeping bug; disagreement fails verification.

import { VerifyError } from './bundle.ts';

export interface PlanSeat {
  kind: string;
  id: string;
  model?: string;
}

export interface PlanMatchup {
  id: string;
  tags: string[];
  board: string;
  players: number;
  clusters: number;
  candidate: PlanSeat;
  field: PlanSeat[];
  roundCap?: number;
  cashDelta?: number[];
}

export interface PlanFile {
  schema: string;
  id: string;
  seedGroup: string;
  roundCap: number;
  models: Record<string, { path: string; id: string }>;
  matchups: PlanMatchup[];
}

export interface ExpectedGame {
  gameId: string;
  matchup: string;
  seed: string;
  cluster: string;
  candidateSeat: number;
  agents: string[];
  board: string;
  turnCap: number;
  players: number;
}

export function expandPlan(p: PlanFile): Map<string, ExpectedGame> {
  const out = new Map<string, ExpectedGame>();
  for (const m of p.matchups) {
    if (m.field.length !== m.players - 1) throw new VerifyError('plan', `matchup ${m.id} field size`);
    for (let c = 0; c < m.clusters; c++) {
      const cluster = `${p.seedGroup}/${m.id}/${c}`;
      for (let r = 0; r < m.players; r++) {
        const agents: string[] = [];
        let f = 0;
        for (let k = 0; k < m.players; k++) agents.push(k === r ? m.candidate.id : m.field[f++]!.id);
        const gameId = `${m.id}/${c}/${r}`;
        out.set(gameId, { gameId, matchup: m.id, seed: cluster, cluster, candidateSeat: r, agents, board: m.board, turnCap: (m.roundCap ?? p.roundCap) * m.players, players: m.players });
      }
    }
  }
  return out;
}

/** Minimal view of a game record that the verifier relies on. */
export interface RawRecord {
  gameId: string;
  seed: string;
  board: string;
  rules: string;
  seats: { seat: number; agent: string; kind: string }[];
  status: string;
  winner: number | null;
  order: number[];
  ranks: number[];
  eliminated: number[];
  turns: number;
  commands: number;
  finalCash: number[];
  finalHash: string;
  counts: Record<string, number>;
  perSeat?: { trades: number }[];
  actions?: { seat: number; a: unknown }[];
}

export interface RawRow {
  matchup: string;
  cluster: string;
  rotation: number;
  candidateSeat: number;
  turnCap: number;
  record: RawRecord;
}

/** Structural consistency of one record; returns problems, empty when sound. */
export function recordProblems(row: RawRow, exp: ExpectedGame): string[] {
  const r = row.record;
  const p: string[] = [];
  const n = exp.players;
  if (r.gameId !== exp.gameId) p.push(`game id ${r.gameId} != ${exp.gameId}`);
  if (r.seed !== exp.seed) p.push(`seed ${r.seed} != planned ${exp.seed}`);
  if (r.board !== exp.board) p.push(`board ${r.board} != planned ${exp.board}`);
  if (row.candidateSeat !== exp.candidateSeat || row.rotation !== exp.candidateSeat) p.push('candidate seat differs from the planned rotation');
  if (row.turnCap !== exp.turnCap) p.push(`turn cap ${row.turnCap} != planned ${exp.turnCap}`);
  if (!Array.isArray(r.seats) || r.seats.length !== n) p.push('seat count');
  else r.seats.forEach((s, k) => s.agent !== exp.agents[k] && p.push(`seat ${k} agent ${s.agent} != planned ${exp.agents[k]}`));
  if (r.status !== 'finished' && r.status !== 'capped') p.push(`status ${r.status}`);
  const ranks = [...(r.ranks ?? [])].sort((a, b) => a - b);
  if (ranks.length !== n || ranks.some((x, i) => x !== i + 1)) p.push('ranks are not a permutation of 1..n');
  if (!Array.isArray(r.finalCash) || r.finalCash.length !== n || r.finalCash.some((c) => !Number.isSafeInteger(c) || c < 0)) p.push('final cash');
  if (!Number.isInteger(r.turns) || r.turns < 1 || r.turns > exp.turnCap + 1) p.push(`turns ${r.turns} outside 1..cap`);
  const elim = new Set(r.eliminated ?? []);
  if (elim.size !== (r.eliminated ?? []).length) p.push('duplicate eliminations');
  for (const e of elim) if ((r.finalCash[e] ?? 1) !== 0) p.push(`eliminated seat ${e} has cash`);
  if (r.status === 'finished') {
    if (r.winner === null || r.winner < 0 || r.winner >= n) p.push('finished game without a valid winner');
    else {
      if (elim.has(r.winner)) p.push('winner was eliminated');
      if (elim.size !== n - 1) p.push(`finished game eliminated ${elim.size} of ${n - 1} opponents`);
      if (r.ranks[r.winner] !== 1) p.push('winner is not ranked first');
    }
  } else if (r.winner !== null) p.push('capped game claims a winner');
  if (typeof r.finalHash !== 'string' || !/^[0-9a-f]{16}$/.test(r.finalHash)) p.push('final hash format');
  return p;
}

/** Small deterministic generator (xorshift32), independent of the engine's. */
function gen(seed: string): () => number {
  let x = 2166136261;
  for (let i = 0; i < seed.length; i++) x = Math.imul(x ^ seed.charCodeAt(i), 16777619) >>> 0;
  if (x === 0) x = 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 4294967296;
  };
}

export interface Rate {
  games: number;
  wins: number;
  rate: number;
  lo: number;
  hi: number;
  clusters: number;
}

/** Win rate of the candidate with a cluster-resampling percentile interval. */
export function candidateRate(rows: RawRow[], failedByCluster: Map<string, number>, reps: number, seed: string): Rate {
  const cl = new Map<string, { w: number; g: number }>();
  for (const r of rows) {
    const c = cl.get(r.cluster) ?? { w: 0, g: 0 };
    c.g += 1;
    if (r.record.winner === r.candidateSeat) c.w += 1;
    cl.set(r.cluster, c);
  }
  for (const [k, n] of failedByCluster) {
    const c = cl.get(k) ?? { w: 0, g: 0 };
    c.g += n;
    cl.set(k, c);
  }
  const list = [...cl.values()];
  const W = list.reduce((a, c) => a + c.w, 0);
  const G = list.reduce((a, c) => a + c.g, 0);
  const rate = G ? W / G : NaN;
  if (list.length < 2) return { games: G, wins: W, rate, lo: NaN, hi: NaN, clusters: list.length };
  const rnd = gen(seed);
  const s: number[] = new Array(reps);
  for (let k = 0; k < reps; k++) {
    let w = 0;
    let g = 0;
    for (let i = 0; i < list.length; i++) {
      const c = list[Math.floor(rnd() * list.length)]!;
      w += c.w;
      g += c.g;
    }
    s[k] = g ? w / g : 0;
  }
  s.sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(reps - 1, Math.max(0, Math.round(q * (reps - 1))))]!;
  return { games: G, wins: W, rate, lo: at(0.025), hi: at(0.975), clusters: list.length };
}

/** Deterministic probe selection from a frozen rule: a hash residue plus a per-matchup minimum. */
export function selectProbes(gameIds: string[], planId: string, modulus: number, perMatchup: number, hash: (s: string) => string): string[] {
  const scored = gameIds.map((g) => ({ g, h: parseInt(hash(`${planId}/${g}`).slice(0, 8), 16) }));
  const picked = new Set(scored.filter((x) => x.h % modulus === 0).map((x) => x.g));
  const byMatchup = new Map<string, { g: string; h: number }[]>();
  for (const x of scored) {
    const m = x.g.split('/')[0]!;
    byMatchup.set(m, [...(byMatchup.get(m) ?? []), x]);
  }
  for (const [, list] of byMatchup) {
    list.sort((a, b) => a.h - b.h);
    for (const x of list.slice(0, perMatchup)) picked.add(x.g);
  }
  return [...picked].sort();
}
