// Execute one GameSpec: build agents, run the harness, and collect training
// samples when asked. Used inside worker threads and directly in tests.

import type { GameRecord, LearnedAgent } from '@deedline/agents';
import { econ, encode, runGame, slotMask } from '@deedline/agents';
import { Rng, observe } from '@deedline/engine';
import type { GameSpec } from './specs.ts';
import { ModelCache, buildAgent, contextFor } from './specs.ts';

export interface SampleBlock {
  /** Seat the samples belong to. */
  seat: number;
  n: number;
  dim: number;
  x: Float32Array;
  mask: Float32Array;
  /** Predicted distributions at generation time; empty for bootstrap blocks. */
  v: Float32Array;
}

export interface GameResult {
  spec: { gameId: string; seed: string; board: string; seats: string[] };
  record: GameRecord;
  samples: SampleBlock[];
  ms: number;
}

const SLOTS = 6;

export function executeGame(spec: GameSpec, models: ModelCache): GameResult {
  const t0 = performance.now();
  const ctx = contextFor(spec.board, spec.rules);
  const agents = spec.seats.map((a) => buildAgent(a, ctx, models));
  const collect = spec.collect;
  const keepRng = new Rng(`keep:${spec.seed}`);
  const boot: { seat: number; x: Float32Array; mask: Float32Array }[] = [];
  const e = econ(ctx);
  const record = runGame(ctx, agents, {
    gameId: spec.gameId,
    seed: spec.seed,
    turnCap: spec.turnCap,
    ...(spec.record !== undefined ? { record: spec.record } : {}),
    ...(spec.audit !== undefined ? { audit: spec.audit } : {}),
    ...(spec.hashEvery !== undefined ? { hashEvery: spec.hashEvery } : {}),
    ...(spec.cashDelta ? { cashDelta: spec.cashDelta } : {}),
    ...(collect?.mode === 'bootstrap'
      ? {
        onEvents: (ev, s) => {
          if (!ev.some((x) => x.e === 'turn')) return;
          for (const p of s.players) {
            if (p.bankrupt || keepRng.float() >= collect.keep) continue;
            const obs = observe(s, p.seat);
            boot.push({ seat: p.seat, x: encode(e, obs, p.seat), mask: slotMask(obs, p.seat) });
          }
        },
      }
      : {}),
  });
  const samples: SampleBlock[] = [];
  if (collect?.mode === 'selfplay') {
    agents.forEach((a, seat) => {
      if (a.kind !== 'learned') return;
      const la = a as LearnedAgent;
      // Only seats playing the network being trained record samples.
      if (!la.p.record) return;
      const kept = la.samples.filter(() => keepRng.float() < collect.keep);
      if (!kept.length) return;
      const dim = kept[0]!.x.length;
      const block: SampleBlock = { seat, n: kept.length, dim, x: new Float32Array(kept.length * dim), mask: new Float32Array(kept.length * SLOTS), v: new Float32Array(kept.length * SLOTS) };
      kept.forEach((smp, i) => {
        block.x.set(smp.x, i * dim);
        block.mask.set(smp.mask, i * SLOTS);
        block.v.set(smp.v, i * SLOTS);
      });
      samples.push(block);
    });
  } else if (collect?.mode === 'bootstrap' && boot.length) {
    const bySeat = new Map<number, typeof boot>();
    for (const b of boot) (bySeat.get(b.seat) ?? bySeat.set(b.seat, []).get(b.seat)!).push(b);
    for (const [seat, list] of bySeat) {
      const dim = list[0]!.x.length;
      const block: SampleBlock = { seat, n: list.length, dim, x: new Float32Array(list.length * dim), mask: new Float32Array(list.length * SLOTS), v: new Float32Array(0) };
      list.forEach((smp, i) => {
        block.x.set(smp.x, i * dim);
        block.mask.set(smp.mask, i * SLOTS);
      });
      samples.push(block);
    }
  }
  return {
    spec: { gameId: spec.gameId, seed: spec.seed, board: spec.board, seats: spec.seats.map((a) => a.id) },
    record,
    samples,
    ms: Math.round(performance.now() - t0),
  };
}
