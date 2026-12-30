import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ModelCache, clusterBootstrap, executeGame, planSpecs, train, wilson } from '../src/index.ts';
import type { Plan, TrainConfig } from '../src/index.ts';

describe('statistics', () => {
  it('wilson interval matches the closed form on known values', () => {
    const w = wilson(5, 10);
    expect(w.lo).toBeCloseTo(0.2366, 3);
    expect(w.hi).toBeCloseTo(0.7634, 3);
    expect(wilson(0, 20).lo).toBe(0);
  });

  it('cluster bootstrap is deterministic and brackets the estimate', () => {
    const units = Array.from({ length: 200 }, (_, i) => ({ cluster: `c${Math.floor(i / 4)}`, num: i % 3 === 0 ? 1 : 0, den: 1 }));
    const a = clusterBootstrap(units, 500, 's');
    const b = clusterBootstrap(units, 500, 's');
    expect(a).toEqual(b);
    expect(a.lo).toBeLessThanOrEqual(a.est);
    expect(a.hi).toBeGreaterThanOrEqual(a.est);
    expect(a.clusters).toBe(50);
  });

  it('preserves seeded cluster intervals under row and cluster reordering', () => {
    const units = [
      { cluster: 'a', num: 0, den: 2 }, { cluster: 'a', num: 1, den: 7 },
      { cluster: 'b', num: 4, den: 5 }, { cluster: 'c', num: 9, den: 10 },
      { cluster: 'd', num: 2, den: 11 }, { cluster: 'e', num: 5, den: 6 },
    ];
    for (const seed of ['one', 'two', 'three', 'four']) {
      const baseline = clusterBootstrap(units, 31, seed);
      expect(baseline.clusters).toBe(5);
      expect(baseline.est).toBeCloseTo(21 / 41, 12);
      for (let offset = 0; offset < units.length; offset++) {
        const rotated = [...units.slice(offset), ...units.slice(0, offset)];
        expect(clusterBootstrap(rotated, 31, seed)).toEqual(baseline);
        expect(clusterBootstrap(rotated.slice().reverse(), 31, seed)).toEqual(baseline);
      }
    }
  });
});

describe('game execution', () => {
  it('is deterministic for a fixed spec', () => {
    const spec = {
      gameId: 'det',
      seed: 'det-seed',
      board: 'harbor',
      rules: 'classic-2025',
      turnCap: 300,
      seats: [
        { kind: 'heuristic' as const, id: 'a' },
        { kind: 'random' as const, id: 'b' },
        { kind: 'heuristic' as const, id: 'c' },
      ],
    };
    const r1 = executeGame(spec, new ModelCache());
    const r2 = executeGame(spec, new ModelCache());
    expect(r1.record.finalHash).toBe(r2.record.finalHash);
    expect(r1.record.commands).toBe(r2.record.commands);
  });

  it('rotates the candidate through every seat within a cluster', () => {
    const plan: Plan = {
      schema: 'deedline.plan/1',
      id: 'p',
      protocol: 'test',
      seedGroup: 'g',
      roundCap: 25,
      models: {},
      matchups: [{ id: 'm', tags: [], board: 'harbor', players: 4, clusters: 3, candidate: { kind: 'random', id: 'cand' }, field: [1, 2, 3].map((k) => ({ kind: 'heuristic' as const, id: `f${k}` })) }],
    };
    const specs = planSpecs(plan);
    expect(specs.length).toBe(12);
    for (let c = 0; c < 3; c++) {
      const seats = specs.filter((x) => x.cluster === `g/m/${c}`).map((x) => x.spec.seats.findIndex((s) => s.id === 'cand'));
      expect(seats.sort()).toEqual([0, 1, 2, 3]);
      expect(new Set(specs.filter((x) => x.cluster === `g/m/${c}`).map((x) => x.spec.seed)).size).toBe(1);
    }
  });
});

describe('training', () => {
  const base = (dir: string, selfplay: number): TrainConfig => ({
    runId: 'tiny',
    seed: 'tiny-seed',
    outDir: dir,
    bootstrapGames: 8,
    selfplayGames: selfplay,
    gamesPerIter: 4,
    hidden: [8],
    lr: 1e-3,
    batch: 16,
    stepsPerIter: 3,
    lambda: 0.7,
    bufferSize: 4000,
    keepBootstrap: 0.5,
    keepSelfplay: 0.5,
    epsilonStart: 0.1,
    epsilonEnd: 0.1,
    roundCap: 120,
    boards: [{ id: 'harbor', weight: 1 }],
    seatWeights: { '3': 1 },
    league: { self: 0.6, heuristic: 0.4, checkpoint: 0 },
    checkpointEvery: 1,
    workers: 2,
  });

  it('changes parameters, writes a verified model, and resumes to the identical result', async () => {
    const quiet = { log: () => { } };
    const d1 = mkdtempSync(join(tmpdir(), 'dl-train-a-'));
    const straight = await train(base(d1, 8), quiet);
    const log = readFileSync(join(d1, 'train-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(log.length).toBe(4);
    // Iterations that took gradient steps (loss recorded) must move the weights.
    const stepped = log.filter((e: { loss: number | null }) => e.loss !== null);
    expect(stepped.length).toBeGreaterThanOrEqual(2);
    expect(stepped.every((e: { paramDelta: number }) => e.paramDelta > 0)).toBe(true);
    const manifest = JSON.parse(readFileSync(join(d1, 'manifest.json'), 'utf8'));
    expect(manifest.verifiedId).toBe(true);

    const d2 = mkdtempSync(join(tmpdir(), 'dl-train-b-'));
    await train(base(d2, 4), quiet);
    const resumed = await train(base(d2, 8), { ...quiet, resume: true });
    expect(resumed.modelId).toBe(straight.modelId);
  });
});
