// Re-execution of a recorded game with the exact agents, parameters and
// model bytes the plan names, from the trusted checkout. If the bundle's
// game was produced by a different model or different code, the rerun
// diverges and the final state hash differs.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentSpec, GameSpec } from '@deedline/arena';
import { ModelCache, executeGame } from '@deedline/arena';
import type { ModelFile } from '@deedline/nn';
import type { PlanFile, PlanSeat, RawRow } from './recompute.ts';

const caches = new Map<string, ModelCache>();

function cacheFor(src: string, plan: PlanFile): ModelCache {
  const key = `${src}|${plan.id}`;
  let c = caches.get(key);
  if (!c) {
    c = new ModelCache();
    for (const [k, m] of Object.entries(plan.models)) c.put(k, JSON.parse(readFileSync(join(src, m.path), 'utf8')) as ModelFile);
    caches.set(key, c);
  }
  return c;
}

function seatSpec(t: PlanSeat & Record<string, unknown>, plan: PlanFile): AgentSpec {
  if (t.model) {
    const m = plan.models[t.model];
    if (!m) throw new Error(`unknown model ${t.model}`);
    return { ...t, model: { id: m.id, key: t.model } } as unknown as AgentSpec;
  }
  return t as unknown as AgentSpec;
}

export function rerunGame(src: string, plan: PlanFile, row: RawRow): string[] {
  const [mid, c, r] = row.record.gameId.split('/');
  const m = plan.matchups.find((x) => x.id === mid);
  if (!m) return [`matchup ${mid} not in plan`];
  const rot = Number(r);
  const seats: AgentSpec[] = [];
  let f = 0;
  for (let k = 0; k < m.players; k++) seats.push(seatSpec((k === rot ? m.candidate : m.field[f++]!) as PlanSeat & Record<string, unknown>, plan));
  const cashDelta = m.cashDelta ? seats.map((_, k) => m.cashDelta![(k - rot + m.players) % m.players] ?? 0) : undefined;
  const spec: GameSpec = {
    gameId: row.record.gameId,
    seed: `${plan.seedGroup}/${mid}/${c}`,
    board: m.board,
    rules: 'classic-2025',
    turnCap: (m.roundCap ?? plan.roundCap) * m.players,
    seats,
    record: false,
    ...(cashDelta ? { cashDelta } : {}),
  };
  const out = executeGame(spec, cacheFor(src, plan));
  const p: string[] = [];
  if (out.record.finalHash !== row.record.finalHash) p.push(`re-executed final hash ${out.record.finalHash} != recorded ${row.record.finalHash}`);
  if (out.record.winner !== row.record.winner) p.push(`re-executed winner ${out.record.winner} != recorded ${row.record.winner}`);
  if (out.record.commands !== row.record.commands) p.push(`re-executed ${out.record.commands} commands, recorded ${row.record.commands}`);
  return p;
}
