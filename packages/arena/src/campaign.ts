// Campaign runner: executes a frozen plan of matchups and writes raw game
// records. It does not compute any pass/fail decision; summarize.ts reports
// results and the separate verifier package recomputes and replays them.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { ModelFile } from '@deedline/nn';
import { Pool } from './pool.ts';
import type { AgentSpec, GameSpec } from './specs.ts';

export type SeatTemplate =
  | { kind: 'random'; id: string }
  | { kind: 'heuristic'; id: string; params?: Record<string, unknown>; base?: 'tuned' | 'default' }
  | { kind: 'search'; id: string; params?: Record<string, unknown>; model?: string }
  | { kind: 'learned'; id: string; model: string; params?: Record<string, unknown> };

export interface Matchup {
  id: string;
  tags: string[];
  board: string;
  players: number;
  /** Number of seed clusters; each cluster is played once per seat rotation. */
  clusters: number;
  candidate: SeatTemplate;
  field: SeatTemplate[];
  /** Games are capped after this many rounds; defaults to the plan's roundCap. */
  roundCap?: number;
  /** Starting-cash adjustment by seat offset from the candidate (variant setup). */
  cashDelta?: number[];
}

export interface Plan {
  schema: 'deedline.plan/1';
  id: string;
  /** Experiment plan document version this file implements. */
  protocol: string;
  seedGroup: string;
  roundCap: number;
  models: Record<string, { path: string; id: string }>;
  matchups: Matchup[];
}

export function loadPlan(path: string): Plan {
  const p = JSON.parse(readFileSync(path, 'utf8')) as Plan;
  if (p.schema !== 'deedline.plan/1') throw new Error('unsupported plan schema');
  const ids = new Set<string>();
  for (const m of p.matchups) {
    if (ids.has(m.id)) throw new Error(`duplicate matchup id ${m.id}`);
    ids.add(m.id);
    if (m.field.length !== m.players - 1) throw new Error(`matchup ${m.id}: field must have players-1 seats`);
    if (m.players < 2 || m.players > 6) throw new Error(`matchup ${m.id}: 2-6 players`);
    if (!Number.isInteger(m.clusters) || m.clusters < 1) throw new Error(`matchup ${m.id}: clusters must be a positive integer`);
  }
  return p;
}

export function planGames(p: Plan): number {
  return p.matchups.reduce((a, m) => a + m.clusters * m.players, 0);
}

function resolveSeat(t: SeatTemplate, plan: Plan): AgentSpec {
  if (t.kind === 'learned' || (t.kind === 'search' && t.model)) {
    const key = t.model!;
    const m = plan.models[key];
    if (!m) throw new Error(`plan references unknown model ${key}`);
    return { ...(t as object), model: { id: m.id, key } } as AgentSpec;
  }
  return t as AgentSpec;
}

export interface PlannedGame {
  matchup: Matchup;
  spec: GameSpec;
  cluster: string;
  rotation: number;
}

/** Every game spec of a plan, in a fixed order. Seats rotate within each cluster. */
export function planSpecs(plan: Plan, clusterLimit?: number): PlannedGame[] {
  const out: PlannedGame[] = [];
  for (const m of plan.matchups) {
    const clusters = clusterLimit ? Math.min(clusterLimit, m.clusters) : m.clusters;
    for (let c = 0; c < clusters; c++) {
      const cluster = `${plan.seedGroup}/${m.id}/${c}`;
      for (let r = 0; r < m.players; r++) {
        const seats: AgentSpec[] = [];
        let f = 0;
        for (let k = 0; k < m.players; k++) seats.push(k === r ? resolveSeat(m.candidate, plan) : resolveSeat(m.field[f++]!, plan));
        const cashDelta = m.cashDelta ? seats.map((_, k) => m.cashDelta![(k - r + m.players) % m.players] ?? 0) : undefined;
        out.push({
          matchup: m,
          cluster,
          rotation: r,
          spec: {
            gameId: `${m.id}/${c}/${r}`,
            seed: cluster,
            board: m.board,
            rules: 'classic-2025',
            turnCap: (m.roundCap ?? plan.roundCap) * m.players,
            seats,
            record: true,
            ...(cashDelta ? { cashDelta } : {}),
          },
        });
      }
    }
  }
  return out;
}

export interface CampaignRow {
  matchup: string;
  tags: string[];
  cluster: string;
  rotation: number;
  candidateSeat: number;
  board: string;
  turnCap: number;
  cashDelta: number[] | null;
  ms: number;
  record: unknown;
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export interface CampaignOptions {
  workers?: number;
  matchups?: string[];
  clusterLimit?: number;
  root?: string;
  log?: (s: string) => void;
}

export interface CampaignSummary {
  schema: 'deedline.campaign/1';
  plan: string;
  planSha256: string;
  protocol: string;
  requested: number;
  completedRecords: number;
  failures: { gameId: string; error: string }[];
  seconds: number;
  clusterLimit: number | null;
  files: { matchup: string; path: string; games: number; sha256: string; bytes: number }[];
  models: Record<string, { path: string; id: string; sha256: string }>;
}

export async function executeCampaign(planPath: string, outDir: string, o: CampaignOptions = {}): Promise<CampaignSummary> {
  const log = o.log ?? ((s: string) => console.log(s));
  const root = o.root ?? process.cwd();
  const plan = loadPlan(planPath);
  mkdirSync(join(outDir, 'games'), { recursive: true });
  const pool = new Pool(o.workers ?? 7);
  const models: CampaignSummary['models'] = {};
  for (const [key, m] of Object.entries(plan.models)) {
    const path = resolve(root, m.path);
    if (!existsSync(path)) throw new Error(`model ${key} missing at ${m.path}`);
    const file = JSON.parse(readFileSync(path, 'utf8')) as ModelFile;
    if (file.id !== m.id) throw new Error(`model ${key} at ${m.path} has id ${file.id}, plan says ${m.id}`);
    pool.setModel(key, file);
    models[key] = { path: m.path, id: m.id, sha256: sha256File(path) };
  }
  const only = o.matchups?.length ? new Set(o.matchups) : null;
  const todo = planSpecs(plan, o.clusterLimit).filter((x) => !only || only.has(x.matchup.id));
  const t0 = performance.now();
  const byMatchup = new Map<string, string[]>();
  const remaining = new Map<string, number>();
  for (const x of todo) remaining.set(x.matchup.id, (remaining.get(x.matchup.id) ?? 0) + 1);
  const failures: { gameId: string; error: string }[] = [];
  const files: CampaignSummary['files'] = [];
  let done = 0;
  function saveMatchup(id: string): void {
    const lines = byMatchup.get(id);
    byMatchup.delete(id);
    if (!lines?.length) return;
    // Sort independently of worker completion order and publish a whole shard.
    lines.sort();
    const gz = gzipSync(Buffer.from(lines.join('\n') + '\n'), { level: 6 });
    const rel = `games/${id}.jsonl.gz`;
    const path = join(outDir, rel);
    writeFileSync(`${path}.partial`, gz);
    renameSync(`${path}.partial`, path);
    files.push({ matchup: id, path: rel, games: lines.length, sha256: createHash('sha256').update(gz).digest('hex'), bytes: gz.length });
    log(`  saved ${id}: ${lines.length} games`);
  }
  try {
    await pool.runAll(
      todo.map((x) => x.spec),
      (out) => {
        const x = todo[out.index]!;
        const id = x.matchup.id;
        done++;
        if (!out.result) {
          failures.push({ gameId: x.spec.gameId, error: out.error ?? 'unknown' });
        } else {
          const row: CampaignRow = {
            matchup: id,
            tags: x.matchup.tags,
            cluster: x.cluster,
            rotation: x.rotation,
            candidateSeat: x.rotation,
            board: x.spec.board,
            turnCap: x.spec.turnCap ?? 0,
            cashDelta: x.spec.cashDelta ?? null,
            ms: out.result.ms,
            record: out.result.record,
          };
          const list = byMatchup.get(id) ?? [];
          list.push(JSON.stringify(row));
          byMatchup.set(id, list);
        }
        const left = remaining.get(id)! - 1;
        remaining.set(id, left);
        if (left === 0) saveMatchup(id);
        if (done % 250 === 0) log(`  ${done}/${todo.length} games, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
      },
    );
  } finally {
    await pool.close();
  }
  files.sort((a, b) => a.matchup.localeCompare(b.matchup));
  const summary: CampaignSummary = {
    schema: 'deedline.campaign/1',
    plan: plan.id,
    planSha256: sha256File(planPath),
    protocol: plan.protocol,
    requested: todo.length,
    completedRecords: todo.length - failures.length,
    failures,
    seconds: Math.round((performance.now() - t0) / 1000),
    clusterLimit: o.clusterLimit ?? null,
    files,
    models,
  };
  writeFileSync(join(outDir, 'campaign.json'), JSON.stringify(summary, null, 2));
  log(`campaign ${plan.id}: ${summary.completedRecords}/${todo.length} records in ${summary.seconds}s, ${failures.length} failures`);
  return summary;
}

export async function runCampaign(planPath: string, outDir: string, a: Record<string, string>): Promise<void> {
  const s = await executeCampaign(planPath, outDir, {
    workers: Number(a.workers ?? 7),
    ...(a.matchup ? { matchups: a.matchup.split(',') } : {}),
    ...(a['cluster-limit'] ? { clusterLimit: Number(a['cluster-limit']) } : {}),
  });
  if (s.failures.length) process.exitCode = 1;
}
