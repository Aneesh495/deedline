// Throughput and latency benchmarks on the current machine. Each benchmark
// reports a median over repeats so one slow repeat does not dominate.
//   node tools/bench.ts --out runs/bench.json

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import os from 'node:os';
import { HeuristicAgent, LearnedAgent, NetValue, RandomAgent, SearchAgent, TUNED_HEURISTIC, econ, encode, runGame } from '../packages/agents/src/index.ts';
import { CLASSIC_2025, HARBOR, Rng, apply, checkInvariants, cloneState, decisionSeats, enumerateActions, legalSet, makeContext, makeSnapshot, newGame, observe, readSnapshot, stateHash } from '../packages/engine/src/index.ts';
import type { ModelFile } from '../packages/nn/src/index.ts';
import { loadModel } from '../packages/nn/src/index.ts';

const argv = process.argv.slice(2);
const outIdx = argv.indexOf('--out');
const out = outIdx >= 0 ? argv[outIdx + 1]! : 'runs/bench.json';
const ctx = makeContext(HARBOR, CLASSIC_2025);
const median = (xs: number[]) => xs.slice().sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const results: Record<string, unknown> = {};

function time(name: string, repeats: number, fn: () => number): void {
  const rates: number[] = [];
  for (let r = 0; r < repeats; r++) {
    const t0 = performance.now();
    const units = fn();
    rates.push(units / ((performance.now() - t0) / 1000));
  }
  results[name] = { perSecond: Math.round(median(rates)), repeats };
  console.log(`${name.padEnd(36)} ${Math.round(median(rates)).toLocaleString('en-US')} /s`);
}

// Raw engine: random legal commands, no agents.
time('engine commands (random legal)', 5, () => {
  const s = newGame(ctx, { seats: [{ name: 'a' }, { name: 'b' }, { name: 'c' }, { name: 'd' }], seed: 'bench', options: { turnCap: 300 } });
  const rng = new Rng('bench');
  let n = 0;
  while ((s.status === 'order' || s.status === 'playing') && n < 20_000) {
    const seat = decisionSeats(s)[0]!;
    const acts = enumerateActions(legalSet(ctx, s, seat)).filter((a) => a.t !== 'bankrupt' || Math.random() < 0.01);
    apply(ctx, s, seat, rng.pick(acts.length ? acts : enumerateActions(legalSet(ctx, s, seat))));
    n++;
  }
  return n;
});

const mid = (() => {
  const r = runGame(ctx, [new HeuristicAgent('a'), new HeuristicAgent('b'), new HeuristicAgent('c'), new HeuristicAgent('d')], { gameId: 'b', seed: 'bench-mid', turnCap: 120, record: true });
  const s = newGame(ctx, { seats: r.seats.map((x) => ({ name: `${x.agent}#${x.seat}` })), seed: 'bench-mid', options: { turnCap: 120 } });
  for (const x of r.actions!) apply(ctx, s, x.seat, x.a);
  return s;
})();
time('state clone', 5, () => {
  for (let i = 0; i < 20_000; i++) cloneState(mid);
  return 20_000;
});
time('seat observation', 5, () => {
  for (let i = 0; i < 20_000; i++) observe(mid, i % 4);
  return 20_000;
});
time('legal set', 5, () => {
  for (let i = 0; i < 5_000; i++) legalSet(ctx, mid, i % 4);
  return 5_000;
});
time('invariant check', 5, () => {
  for (let i = 0; i < 5_000; i++) checkInvariants(ctx, mid);
  return 5_000;
});
time('state hash', 5, () => {
  for (let i = 0; i < 5_000; i++) stateHash(mid);
  return 5_000;
});
time('snapshot write and verified read', 3, () => {
  for (let i = 0; i < 500; i++) readSnapshot(makeSnapshot(mid));
  return 500;
});
const e = econ(ctx);
time('observation encoding', 5, () => {
  const obs = observe(mid, 0);
  for (let i = 0; i < 5_000; i++) encode(e, obs, 0);
  return 5_000;
});
const file = JSON.parse(readFileSync('models/L-A.model.json', 'utf8')) as ModelFile;
const value = new NetValue(loadModel(file, file.id), file.id);
time('value network evaluation', 5, () => {
  const obs = observe(mid, 0);
  for (let i = 0; i < 5_000; i++) value.probs(e, obs, 0);
  return 5_000;
});

function games(name: string, mk: () => ReturnType<typeof makeAgents>, n: number): void {
  const t0 = performance.now();
  let turns = 0;
  let decMs = 0;
  let decisions = 0;
  for (let g = 0; g < n; g++) {
    const agents = mk();
    const r = runGame(ctx, agents, { gameId: `${name}-${g}`, seed: `bench-${name}-${g}`, turnCap: 800 });
    turns += r.turns;
    decMs += r.decisionMs[0]!;
    decisions += r.commands / agents.length;
  }
  const secs = (performance.now() - t0) / 1000;
  results[`games ${name}`] = { games: n, gamesPerSecond: +(n / secs).toFixed(2), turnsPerSecond: Math.round(turns / secs), candidateMsPerCommand: +(decMs / decisions).toFixed(3) };
  console.log(`games ${name.padEnd(30)} ${(n / secs).toFixed(2)} games/s, ${Math.round(turns / secs)} turns/s, seat 0 ${(decMs / decisions).toFixed(2)} ms per command`);
}
function makeAgents(kind: string) {
  const field = [new HeuristicAgent('h1', TUNED_HEURISTIC), new HeuristicAgent('h2', TUNED_HEURISTIC), new HeuristicAgent('h3', TUNED_HEURISTIC)];
  if (kind === 'random') return [new RandomAgent('r'), ...field];
  if (kind === 'learned') return [new LearnedAgent('L', value), ...field];
  if (kind === 'search') return [new SearchAgent('s'), ...field];
  return [new HeuristicAgent('h0', TUNED_HEURISTIC), ...field];
}
games('heuristic x4', () => makeAgents('heuristic'), 20);
games('learned + 3 heuristic', () => makeAgents('learned'), 10);
games('search + 3 heuristic', () => makeAgents('search'), 4);

const report = { schema: 'deedline.bench/1', at: new Date().toISOString(), node: process.version, cpu: os.cpus()[0]?.model, cores: os.cpus().length, singleThread: true, results };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(report, null, 1));
console.log(`written ${out}`);
