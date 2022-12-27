import { describe, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HeuristicAgent, RandomAgent, runGame } from '@deedline/agents';
import { CLASSIC_2025, HARBOR, makeContext } from '@deedline/engine';
import { VerifyError, candidateRate, checkManifest, expandPlan, insidePath, recordProblems, replayRecord, selectProbes, sha256 } from '../src/index.ts';
import type { PlanFile, RawRecord, RawRow } from '../src/index.ts';

const plan: PlanFile = {
  schema: 'deedline.plan/1',
  id: 'p',
  seedGroup: 'g',
  roundCap: 50,
  models: {},
  matchups: [{ id: 'm', tags: [], board: 'harbor', players: 3, clusters: 2, candidate: { kind: 'heuristic', id: 'cand' }, field: [{ kind: 'random', id: 'r1' }, { kind: 'random', id: 'r2' }] }],
};

function realRow(gameId: string): RawRow {
  const exp = expandPlan(plan).get(gameId)!;
  const ctx = makeContext(HARBOR, CLASSIC_2025);
  const agents = exp.agents.map((id) => (id === 'cand' ? new HeuristicAgent(id) : new RandomAgent(id)));
  const rec = runGame(ctx, agents, { gameId, seed: exp.seed, turnCap: exp.turnCap, record: true });
  return { matchup: 'm', cluster: exp.cluster, rotation: exp.candidateSeat, candidateSeat: exp.candidateSeat, turnCap: exp.turnCap, record: rec as unknown as RawRecord };
}

describe('verifier building blocks', () => {
  it('expands a plan with rotations and per-cluster seeds', () => {
    const e = expandPlan(plan);
    expect(e.size).toBe(6);
    expect(e.get('m/1/2')).toMatchObject({ seed: 'g/m/1', candidateSeat: 2, agents: ['r1', 'r2', 'cand'], turnCap: 150 });
  });

  it('accepts a genuine record, replays it exactly, and flags structural tampering', () => {
    const row = realRow('m/0/1');
    const exp = expandPlan(plan).get('m/0/1')!;
    expect(recordProblems(row, exp)).toEqual([]);
    const out = replayRecord(row.record, null, row.turnCap);
    expect(out.problems).toEqual([]);
    expect(out.ok).toBe(true);
    const bad = JSON.parse(JSON.stringify(row)) as RawRow;
    bad.record.seed = 'other';
    expect(recordProblems(bad, exp).some((p) => p.includes('seed'))).toBe(true);
    const cut = JSON.parse(JSON.stringify(row)) as RawRow;
    cut.record.actions!.pop();
    expect(replayRecord(cut.record, null, cut.turnCap).ok).toBe(false);
  });

  it('computes a cluster interval that contains the point estimate', () => {
    const rows = ['m/0/0', 'm/0/1', 'm/0/2', 'm/1/0', 'm/1/1', 'm/1/2'].map(realRow);
    const r = candidateRate(rows, new Map(), 500, 's');
    expect(r.games).toBe(6);
    expect(r.lo).toBeLessThanOrEqual(r.rate);
    expect(r.hi).toBeGreaterThanOrEqual(r.rate);
  });

  it('selects probes deterministically with a per-matchup minimum', () => {
    const ids = Array.from({ length: 300 }, (_, i) => `x/${i}/0`);
    const a = selectProbes(ids, 'p', 61, 2, sha256);
    expect(a).toEqual(selectProbes(ids, 'p', 61, 2, sha256));
    expect(a.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects manifest paths that escape the bundle and hash mismatches', () => {
    const d = mkdtempSync(join(tmpdir(), 'dl-ver-'));
    expect(() => insidePath(d, '../etc/passwd')).toThrow(VerifyError);
    mkdirSync(join(d, 'a'));
    writeFileSync(join(d, 'a', 'f.txt'), 'hello');
    expect(checkManifest(d, { schema: 'deedline.manifest/1', runId: 'x', profile: 'diag', files: [{ path: 'a/f.txt', sha256: sha256('hello'), bytes: 5 }] }).files).toBe(1);
    expect(() => checkManifest(d, { schema: 'deedline.manifest/1', runId: 'x', profile: 'diag', files: [{ path: 'a/f.txt', sha256: sha256('hellO'), bytes: 5 }] })).toThrow(/hash/);
  });
});
