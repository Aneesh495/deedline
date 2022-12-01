// Campaign runner: executes a frozen plan of matchups and writes raw game
// records. It does not compute any pass/fail decision; summarize.ts reports
// results and the separate verifier package recomputes and replays them.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { ModelFile } from '@deedline/nn';
import { Pool } from './pool.ts';
import type { AgentSpec, GameSpec } from './specs.ts';

export type SeatTemplate =
  | { kind: 'random'; id: string }
  | { kind: 'heuristic'; id: string; params?: Record<string, unknown> }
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
  cashDelta?: number[];
}

export interface Plan {
  schema: 'deedline.plan/1';
  id: string;
  seedGroup: string;
  turnCap: number;
  models: Record<string, { path: string; id: string }>;
  matchups: Matchup[];
}

export function loadPlan(path: string): Plan {
  const p = JSON.parse(readFileSync(path, 'utf8')) as Plan;
  if (p.schema !== 'deedline.plan/1') throw new Error('unsupported plan schema');
  for (const m of p.matchups) {
    if (m.field.length !== m.players - 1) throw new Error(`matchup ${m.id}: field must have players-1 seats`);
  }
  return p;
}

function resolve(t: SeatTemplate, plan: Plan): AgentSpec {
  if (t.kind === 'learned' || (t.kind === 'search' && t.model)) {
    const key = t.model!;
    const m = plan.models[key];
    if (!m) throw new Error(`plan references unknown model ${key}`);
    return { ...(t as object), model: { id: m.id, key } } as AgentSpec;
  }
  return t as AgentSpec;
}

/** Every game spec of a plan, in a fixed order. Seats rotate within each cluster. */
export function planSpecs(plan: Plan): { matchup: Matchup; spec: GameSpec; cluster: string; rotation: number }[] {
  const out: { matchup: Matchup; spec: GameSpec; cluster: string; rotation: number }[] = [];
  for (const m of plan.matchups) {
    for (let c = 0; c < m.clusters; c++) {
      const cluster = `${plan.seedGroup}/${m.id}/${c}`;
      for (let r = 0; r < m.players; r++) {
        const seats: AgentSpec[] = [];
        let f = 0;
        for (let k = 0; k < m.players; k++) seats.push(k === r ? resolve(m.candidate, plan) : resolve(m.field[f++]!, plan));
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
            turnCap: plan.turnCap,
            seats,
            record: true,
            hashEvery: 0,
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
  ms: number;
  record: unknown;
}

export async function runCampaign(planPath: string, outDir: string, a: Record<string, string>): Promise<void> {
  const plan = loadPlan(planPath);
  mkdirSync(join(outDir, 'games'), { recursive: true });
  const pool = new Pool(Number(a.workers ?? 7));
  for (const [key, m] of Object.entries(plan.models)) {
    const file = JSON.parse(readFileSync(m.path, 'utf8')) as ModelFile;
    if (file.id !== m.id) throw new Error(`model ${key} at ${m.path} has id ${file.id}, plan says ${m.id}`);
    pool.setModel(key, file);
  }
  const all = planSpecs(plan);
  const only = a.matchup ? new Set(a.matchup.split(',')) : null;
  const t0 = performance.now();
  const byMatchup = new Map<string, string[]>();
  const failures: { gameId: string; error: string }[] = [];
  let done = 0;
  const todo = all.filter((x) => !only || only.has(x.matchup.id));
  await pool.runAll(
    todo.map((x) => x.spec),
    (o) => {
      const x = todo[o.index]!;
      done++;
      if (!o.result) {
        failures.push({ gameId: x.spec.gameId, error: o.error ?? 'unknown' });
        return;
      }
      const row: CampaignRow = { matchup: x.matchup.id, tags: x.matchup.tags, cluster: x.cluster, rotation: x.rotation, candidateSeat: x.rotation, ms: o.result.ms, record: o.result.record };
      const list = byMatchup.get(x.matchup.id) ?? [];
      list.push(JSON.stringify(row));
      byMatchup.set(x.matchup.id, list);
      if (done % 500 === 0) console.log(`  ${done}/${todo.length} games, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    },
  );
  await pool.close();
  const files: { matchup: string; path: string; games: number; sha256: string; bytes: number }[] = [];
  for (const [id, lines] of byMatchup) {
    // Stable order regardless of completion order.
    lines.sort();
    const gz = gzipSync(Buffer.from(lines.join('\n') + '\n'), { level: 9 });
    const path = join(outDir, 'games', `${id}.jsonl.gz`);
    writeFileSync(path, gz);
    files.push({ matchup: id, path: `games/${id}.jsonl.gz`, games: lines.length, sha256: createHash('sha256').update(gz).digest('hex'), bytes: gz.length });
  }
  writeFileSync(
    join(outDir, 'campaign.json'),
    JSON.stringify({ schema: 'deedline.campaign/1', plan: plan.id, planSha256: createHash('sha256').update(readFileSync(planPath)).digest('hex'), requested: todo.length, completedRecords: todo.length - failures.length, failures, seconds: Math.round((performance.now() - t0) / 1000), files }, null, 2),
  );
  console.log(`campaign ${plan.id}: ${todo.length - failures.length}/${todo.length} records in ${((performance.now() - t0) / 1000).toFixed(0)}s, ${failures.length} failures`);
  if (failures.length) process.exitCode = 1;
}
