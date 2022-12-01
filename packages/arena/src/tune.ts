// Coordinate search for the heuristic baseline's parameters.
//
// One parameter is varied at a time over a short list of values. Each
// value is scored by the win rate of one challenger seat against three
// copies of the current best, in four-player games with seats rotated, on a
// dedicated tuning seed group that never overlaps evaluation seeds. A value
// replaces the incumbent only if its win rate exceeds the incumbent's
// self-play rate (0.25 by symmetry) by more than one standard error. The
// full log of comparisons is kept with the tuned parameters.

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_HEURISTIC, mergeParams } from '@deedline/agents';
import type { HeuristicParams } from '@deedline/agents';
import { Pool } from './pool.ts';
import type { GameSpec, HeuristicPatch } from './specs.ts';

interface Knob {
  name: string;
  values: number[];
  patch: (v: number) => HeuristicPatch;
}

const KNOBS: Knob[] = [
  { name: 'reserveMult', values: [0.5, 1.0, 1.6], patch: (v) => ({ reserveMult: v }) },
  { name: 'alwaysBuyAbove', values: [150, 350, 600], patch: (v) => ({ alwaysBuyAbove: v }) },
  { name: 'buyMargin', values: [0.7, 0.9, 1.15], patch: (v) => ({ buyMargin: v }) },
  { name: 'bidFactor', values: [0.8, 0.95, 1.15], patch: (v) => ({ bidFactor: v }) },
  { name: 'buildRoi', values: [0.0005, 0.002, 0.005], patch: (v) => ({ buildRoi: v }) },
  { name: 'jailLeaveOwned', values: [0.35, 0.55, 0.8], patch: (v) => ({ jailLeaveOwned: v }) },
  { name: 'multiFactor', values: [0.4, 0.55, 0.8], patch: (v) => ({ negotiation: { multiFactor: v } }) },
  { name: 'horizonRounds', values: [25, 40, 70], patch: (v) => ({ valuation: { horizonRounds: v } }) },
];

export interface TuneLogEntry {
  round: number;
  knob: string;
  value: number;
  games: number;
  wins: number;
  rate: number;
  se: number;
  accepted: boolean;
}

function toPatch(p: HeuristicParams): HeuristicPatch {
  return JSON.parse(JSON.stringify(p)) as HeuristicPatch;
}

export async function tune(a: Record<string, string>): Promise<void> {
  const rounds = Number(a.rounds ?? 2);
  const games = Number(a.games ?? 160);
  const out = a.out ?? 'packages/agents/tuned/heuristic-v1.json';
  const pool = new Pool(Number(a.workers ?? 7));
  let best: HeuristicParams = DEFAULT_HEURISTIC;
  const log: TuneLogEntry[] = [];
  let totalGames = 0;
  const t0 = performance.now();
  try {
    for (let r = 0; r < rounds; r++) {
      for (const knob of KNOBS) {
        let roundBest: { v: number; rate: number; se: number } | null = null;
        for (const v of knob.values) {
          const challenger = mergeParams(best, knob.patch(v));
          const specs: GameSpec[] = [];
          for (let g = 0; g < games; g++) {
            const seat = g % 4;
            const seats = [0, 1, 2, 3].map((k) =>
              k === seat
                ? { kind: 'heuristic' as const, id: 'challenger', params: toPatch(challenger) }
                : { kind: 'heuristic' as const, id: `incumbent-${k}`, params: toPatch(best) },
            );
            specs.push({ gameId: `tune-${r}-${knob.name}-${v}-${g}`, seed: `tune-v1/${r}/${knob.name}/${Math.floor(g / 4)}`, board: 'harbor', rules: 'classic-2025', turnCap: 800, seats });
          }
          let wins = 0;
          let n = 0;
          await pool.runAll(specs, (o) => {
            if (!o.result) return;
            n++;
            const rec = o.result.record;
            const ch = rec.seats.find((s) => s.agent === 'challenger')!;
            if (rec.winner === ch.seat) wins++;
          });
          totalGames += n;
          const rate = wins / Math.max(1, n);
          const se = Math.sqrt((0.25 * 0.75) / Math.max(1, n));
          const accepted = rate > 0.25 + se;
          log.push({ round: r, knob: knob.name, value: v, games: n, wins, rate, se, accepted });
          console.log(`round ${r} ${knob.name}=${v}: ${wins}/${n} = ${rate.toFixed(3)} (se ${se.toFixed(3)})${accepted ? ' improves' : ''}`);
          if (accepted && (!roundBest || rate > roundBest.rate)) roundBest = { v, rate, se };
        }
        if (roundBest) {
          best = mergeParams(best, knob.patch(roundBest.v));
          console.log(`  -> ${knob.name} = ${roundBest.v}`);
        }
      }
    }
  } finally {
    await pool.close();
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify(
      {
        schema: 'deedline.tuned/1',
        protocol: 'coordinate search, 1 challenger vs 3 incumbents, 4 players, seats rotated, seed group tune-v1, accept if rate > 0.25 + 1 SE',
        rounds,
        gamesPerValue: games,
        totalGames,
        seconds: Math.round((performance.now() - t0) / 1000),
        params: best,
        log,
      },
      null,
      1,
    ) + '\n',
  );
  console.log(`tuned parameters written to ${out} after ${totalGames} games`);
}
