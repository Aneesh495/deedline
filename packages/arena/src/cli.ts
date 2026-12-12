// Command-line entry for headless work:
//   node packages/arena/src/cli.ts simulate --games 200 --lineup heuristic,heuristic,random,random
//   node packages/arena/src/cli.ts train --run-id r1 --seed s1 --profile diag [--resume]
//   node packages/arena/src/cli.ts tune --rounds 3 --games 160
//   node packages/arena/src/cli.ts campaign --plan plans/eval-v1.json --out evidence/RUN

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from './pool.ts';
import type { ProfileName } from './profiles.ts';
import { trainProfile } from './profiles.ts';
import type { AgentSpec, GameSpec } from './specs.ts';
import { wilson } from './stats.ts';
import { train } from './train.ts';
import { tune } from './tune.ts';
import { loadPlan, runCampaign } from './campaign.ts';
import { writeSummary } from './summarize.ts';

function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[++i]! : 'true';
      out[k] = v;
    }
  }
  return out;
}

function lineupSpec(kinds: string[]): AgentSpec[] {
  return kinds.map((k, i) => {
    if (k === 'random') return { kind: 'random', id: `random-${i}` };
    if (k === 'heuristic') return { kind: 'heuristic', id: `heuristic-${i}` };
    if (k === 'search') return { kind: 'search', id: `search-${i}` };
    throw new Error(`simulate supports random, heuristic and search seats, got ${k}`);
  });
}

async function simulate(a: Record<string, string>): Promise<void> {
  const games = Number(a.games ?? 100);
  if (!Number.isInteger(games) || games < 1) {
    // Number('abc') is NaN and a loop bound of 0 or less ran nothing, yet both exited 0.
    console.error(`simulate needs --games to be a positive whole number, got ${a.games}`);
    process.exitCode = 2;
    return;
  }
  const kinds = (a.lineup ?? 'heuristic,heuristic,random,random').split(',');
  const board = a.board ?? 'harbor';
  const seed = a.seed ?? 'simulate';
  const pool = new Pool(Number(a.workers ?? 7));
  const specs: GameSpec[] = [];
  for (let g = 0; g < games; g++) {
    // Rotate seats so every agent plays every position equally often.
    const rot = g % kinds.length;
    const lineup = lineupSpec([...kinds.slice(rot), ...kinds.slice(0, rot)]);
    specs.push({ gameId: `sim-${g}`, seed: `${seed}/${Math.floor(g / kinds.length)}`, board, rules: 'classic-2025', turnCap: Number(a.cap ?? 1000), seats: lineup, audit: a.audit === 'true' });
  }
  const t0 = performance.now();
  const wins = new Map<string, number>();
  const seats = new Map<string, number>();
  let finished = 0;
  let failed = 0;
  const lines: string[] = [];
  await pool.runAll(specs, (o) => {
    if (!o.result) {
      failed++;
      return;
    }
    const r = o.result.record;
    lines.push(JSON.stringify({ ...r, actions: undefined }));
    if (r.status === 'finished') finished++;
    for (const s of r.seats) {
      const kind = s.agent.replace(/-\d+$/, '');
      seats.set(kind, (seats.get(kind) ?? 0) + 1);
      if (r.winner === s.seat) wins.set(kind, (wins.get(kind) ?? 0) + 1);
    }
  });
  await pool.close();
  const secs = (performance.now() - t0) / 1000;
  console.log(`simulated ${games} games on ${board} in ${secs.toFixed(1)}s (${(games / secs).toFixed(1)} games/s); finished ${finished}, capped ${games - finished - failed}, failed ${failed}`);
  for (const [kind, n] of seats) {
    const w = wilson(wins.get(kind) ?? 0, n);
    console.log(`  ${kind.padEnd(10)} seats ${String(n).padStart(5)}  wins ${String(wins.get(kind) ?? 0).padStart(5)}  rate ${w.p.toFixed(3)}  95% CI [${w.lo.toFixed(3)}, ${w.hi.toFixed(3)}]`);
  }
  if (a.out) {
    mkdirSync(join(a.out, '..'), { recursive: true });
    writeFileSync(a.out, lines.join('\n') + '\n');
    console.log(`records written to ${a.out}`);
  }
  if (failed) process.exitCode = 1;
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  const a = args(rest);
  switch (cmd) {
    case 'simulate':
      return simulate(a);
    case 'train': {
      const profile = (a.profile ?? 'diag') as ProfileName;
      if (profile !== 'diag' && profile !== 'full') throw new Error('profile must be diag or full');
      const runId = a['run-id'] ?? `${profile}-run`;
      const cfg = trainProfile(profile, runId, a.seed ?? runId, a.out ?? join('runs', runId), Number(a.workers ?? 7));
      const r = await train(cfg, { resume: a.resume === 'true' });
      console.log(`model ${r.modelId} written to ${r.modelPath}`);
      return;
    }
    case 'tune':
      return tune(a);
    case 'campaign':
      if (!a.plan || !a.out) throw new Error('campaign needs --plan and --out');
      return runCampaign(a.plan, a.out, a);
    case 'summarize': {
      if (!a.plan || !a.dir) throw new Error('summarize needs --plan and --dir');
      const s = writeSummary(a.dir, loadPlan(a.plan), a['run-id'] ?? 'unnamed', a.commit ?? 'unknown');
      console.log(`H1 pooled ${s.h1.rate.toFixed(3)} [${s.h1.lo.toFixed(3)}, ${s.h1.hi.toFixed(3)}] pass=${s.h1.pass}; report in ${a.dir}/REPORT.md`);
      return;
    }
    default:
      console.error('usage: cli.ts simulate|train|tune|campaign [options]');
      process.exitCode = 2;
  }
}

main().catch((e) => {
  // Report the problem itself; a stack trace buries the message for a bad option value.
  console.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
});
