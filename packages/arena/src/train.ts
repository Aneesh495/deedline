// Self-play training of the value network, from random initialization.
//
// Stage 1 (bootstrap): a league of heuristic variants (and occasional
// random seats) plays; observations at turn starts are labeled with the
// final winner. This teaches the network what winning positions look like
// without any human data.
// Stage 2 (self-play): learned agents using the current network play each
// other, heuristic variants and earlier checkpoints. Each learned seat's
// chosen positions form a trajectory; targets are TD(lambda) returns that
// bootstrap from the network's own predictions and end at the observed
// winner. Capped games produce no targets (their outcome is censored).
//
// Determinism: game seeds derive from (run seed, iteration, index); results
// are ordered by index before entering the replay buffer; minibatches and
// league draws use seeded generators that are part of every checkpoint.
// A resumed run therefore continues exactly as an uninterrupted one would.

import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENCODER_VERSION, SLOTS, econ, encoderSize, slotOrder } from '@deedline/agents';
import { Rng, builtinBoard, makeContext, CLASSIC_2025 } from '@deedline/engine';
import type { RngState } from '@deedline/engine';
import type { ModelFile, OptimizerFile } from '@deedline/nn';
import { Adam, Mlp, loadModel, loadOptimizer, maskedSoftmaxXent, modelId, saveModel, saveOptimizer } from '@deedline/nn';
import { Pool } from './pool.ts';
import type { GameResult } from './run.ts';
import type { AgentSpec, GameSpec, HeuristicPatch, ModelRef } from './specs.ts';

export interface TrainConfig {
  runId: string;
  seed: string;
  outDir: string;
  bootstrapGames: number;
  selfplayGames: number;
  gamesPerIter: number;
  hidden: number[];
  lr: number;
  batch: number;
  stepsPerIter: number;
  lambda: number;
  bufferSize: number;
  keepBootstrap: number;
  keepSelfplay: number;
  epsilonStart: number;
  epsilonEnd: number;
  /** Games are capped after this many rounds (turn cap = rounds x players). */
  roundCap: number;
  boards: { id: string; weight: number }[];
  seatWeights: Record<string, number>;
  league: { self: number; heuristic: number; checkpoint: number };
  checkpointEvery: number;
  workers: number;
}

/** Heuristic styles used as league opponents and for strategy diversity. */
export const STYLES: Record<string, HeuristicPatch> = {
  standard: {},
  builder: { reserveMult: 0.6, buildRoi: 0.001, alwaysBuyAbove: 250 },
  hoarder: { reserveMult: 1.8, buildRoi: 0.004, alwaysBuyAbove: 500 },
  bidder: { bidFactor: 1.15, buyMargin: 0.75 },
  cautiousTrader: { negotiation: { greed: 1.6, multiFactor: 0.9 } },
  noTrade: { trade: false },
};

interface Buffer {
  dim: number;
  cap: number;
  n: number;
  head: number;
  x: Float32Array;
  t: Float32Array;
  m: Float32Array;
}

function newBuffer(dim: number, cap: number): Buffer {
  return { dim, cap, n: 0, head: 0, x: new Float32Array(dim * cap), t: new Float32Array(SLOTS * cap), m: new Float32Array(SLOTS * cap) };
}

function push(b: Buffer, x: Float32Array, t: ArrayLike<number>, m: ArrayLike<number>, xo: number, so: number, to: number): void {
  const i = b.head;
  b.x.set(x.subarray(xo, xo + b.dim), i * b.dim);
  for (let k = 0; k < SLOTS; k++) {
    b.t[i * SLOTS + k] = t[to + k]!;
    b.m[i * SLOTS + k] = m[so + k]!;
  }
  b.head = (b.head + 1) % b.cap;
  b.n = Math.min(b.cap, b.n + 1);
}

function pickWeighted<T extends string>(rng: Rng, w: Record<T, number> | { id: T; weight: number }[]): T {
  const entries: [T, number][] = Array.isArray(w) ? w.map((x) => [x.id, x.weight]) : (Object.entries(w) as [T, number][]);
  const total = entries.reduce((a, [, v]) => a + v, 0);
  let r = rng.float() * total;
  for (const [k, v] of entries) {
    r -= v;
    if (r <= 0) return k;
  }
  return entries[entries.length - 1]![0];
}

function outcomeVector(res: GameResult, seat: number): Float32Array | null {
  const rec = res.record;
  if (rec.status !== 'finished' || rec.winner === null) return null;
  const slots = slotOrder({ players: rec.seats.map((x) => ({ seat: x.seat })), order: rec.order } as never, seat);
  const z = new Float32Array(SLOTS);
  const k = slots.indexOf(rec.winner);
  if (k < 0) return null;
  z[k] = 1;
  return z;
}

export interface IterLog {
  iter: number;
  stage: 'bootstrap' | 'selfplay';
  games: number;
  failed: number;
  capped: number;
  samples: number;
  buffer: number;
  loss: number;
  gradNorm: number;
  paramDelta: number;
  learnedSeats: number;
  learnedWins: number;
  vsHeuristicSeats: number;
  vsHeuristicWins: number;
  meanTurns: number;
  tradesPerGame: number;
  epsilon: number;
  ms: number;
  seeds: string[];
}

interface Checkpoint {
  iter: number;
  gamesDone: number;
  model: ModelFile;
  optimizer: OptimizerFile;
  leagueRng: RngState;
  batchRng: RngState;
  checkpoints: string[];
}

function atomicWrite(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

export async function train(
  cfg: TrainConfig,
  opts: { resume?: boolean; log?: (s: string) => void; stopAfterIterations?: number } = {},
): Promise<{ modelPath: string; modelId: string }> {
  const log = opts.log ?? ((s: string) => console.log(s));
  mkdirSync(cfg.outDir, { recursive: true });
  const ctx = makeContext(builtinBoard('harbor'), CLASSIC_2025);
  const dim = encoderSize(econ(ctx));
  for (const b of cfg.boards) {
    const d2 = encoderSize(econ(makeContext(builtinBoard(b.id), CLASSIC_2025)));
    if (d2 !== dim) throw new Error(`board ${b.id} encodes to ${d2} features, expected ${dim}`);
  }
  const spec = { inputs: dim, hidden: cfg.hidden, outputs: SLOTS, hiddenAct: 'relu' as const };
  let net = new Mlp(spec, `init:${cfg.seed}`);
  let opt = new Adam(net, { lr: cfg.lr });
  let leagueRng = new Rng(`league:${cfg.seed}`);
  let batchRng = new Rng(`batch:${cfg.seed}`);
  let iter = 0;
  let gamesDone = 0;
  let checkpoints: string[] = [];
  const latest = join(cfg.outDir, 'latest.json');
  const logPath = join(cfg.outDir, 'train-log.jsonl');
  const buffer = newBuffer(dim, cfg.bufferSize);

  if (opts.resume && existsSync(latest)) {
    const ck = JSON.parse(readFileSync(latest, 'utf8')) as Checkpoint & { buffer?: { n: number; head: number; x: string; t: string; m: string } };
    net = loadModel(ck.model);
    opt = loadOptimizer(net, ck.optimizer);
    leagueRng = new Rng(ck.leagueRng);
    batchRng = new Rng(ck.batchRng);
    iter = ck.iter;
    gamesDone = ck.gamesDone;
    checkpoints = ck.checkpoints;
    if (ck.buffer) {
      buffer.n = ck.buffer.n;
      buffer.head = ck.buffer.head;
      buffer.x.set(new Float32Array(new Uint8Array(Buffer.from(ck.buffer.x, 'base64')).buffer));
      buffer.t.set(new Float32Array(new Uint8Array(Buffer.from(ck.buffer.t, 'base64')).buffer));
      buffer.m.set(new Float32Array(new Uint8Array(Buffer.from(ck.buffer.m, 'base64')).buffer));
    }
    log(`resumed ${cfg.runId} at iteration ${iter}, ${gamesDone} games`);
  } else {
    writeFileSync(join(cfg.outDir, 'config.json'), JSON.stringify(cfg, null, 2));
    writeFileSync(logPath, '');
  }

  const pool = new Pool(cfg.workers);
  const total = cfg.bootstrapGames + cfg.selfplayGames;
  try {
    while (gamesDone < total) {
      const t0 = performance.now();
      const stage: 'bootstrap' | 'selfplay' = gamesDone < cfg.bootstrapGames ? 'bootstrap' : 'selfplay';
      const nGames = Math.min(cfg.gamesPerIter, (stage === 'bootstrap' ? cfg.bootstrapGames : total) - gamesDone);
      const progress = Math.min(1, Math.max(0, (gamesDone - cfg.bootstrapGames) / Math.max(1, cfg.selfplayGames)));
      const epsilon = cfg.epsilonStart + (cfg.epsilonEnd - cfg.epsilonStart) * progress;
      const curFile = saveModel(net, { encoder: ENCODER_VERSION, run: cfg.runId, iter });
      const curRef: ModelRef = { id: curFile.id, key: `cur-${iter}` };
      pool.setModel(curRef.key, curFile);
      const ckRefs: ModelRef[] = [];
      for (const path of checkpoints.slice(-3)) {
        const f = JSON.parse(readFileSync(path, 'utf8')) as ModelFile;
        const ref = { id: f.id, key: `ck-${f.id.slice(0, 16)}` };
        pool.setModel(ref.key, f);
        ckRefs.push(ref);
      }
      const specs: GameSpec[] = [];
      for (let k = 0; k < nGames; k++) specs.push(makeSpec(cfg, stage, iter, k, leagueRng, curRef, ckRefs, epsilon));

      const results: (GameResult | null)[] = new Array(specs.length).fill(null);
      let failed = 0;
      await pool.runAll(specs, (o) => {
        if (o.result) results[o.index] = o.result;
        else {
          failed++;
          log(`game ${o.spec.gameId} failed: ${o.error?.split('\n')[0]}`);
        }
      });

      // Targets, in game index order for determinism.
      let samples = 0;
      let capped = 0;
      let learnedSeats = 0;
      let learnedWins = 0;
      let vsH = 0;
      let vsHWins = 0;
      let turns = 0;
      let trades = 0;
      for (let k = 0; k < results.length; k++) {
        const r = results[k];
        if (!r) continue;
        turns += r.record.turns;
        trades += r.record.counts.trade ?? 0;
        if (r.record.status !== 'finished') capped++;
        const kinds = r.record.seats.map((x) => x.kind);
        const mixed = kinds.includes('heuristic') && kinds.includes('learned');
        r.record.seats.forEach((x) => {
          if (x.kind !== 'learned') return;
          learnedSeats++;
          if (r.record.winner === x.seat) learnedWins++;
          if (mixed) {
            vsH++;
            if (r.record.winner === x.seat) vsHWins++;
          }
        });
        for (const blk of r.samples) {
          const z = outcomeVector(r, blk.seat);
          if (!z) continue;
          const targets = new Float32Array(blk.n * SLOTS);
          if (blk.v.length === 0) {
            for (let i = 0; i < blk.n; i++) targets.set(z, i * SLOTS);
          } else {
            // TD(lambda) return computed backward from the terminal outcome.
            let G = Float32Array.from(z);
            for (let i = blk.n - 1; i >= 0; i--) {
              targets.set(G, i * SLOTS);
              const next = new Float32Array(SLOTS);
              for (let j = 0; j < SLOTS; j++) next[j] = (1 - cfg.lambda) * blk.v[i * SLOTS + j]! + cfg.lambda * G[j]!;
              G = next;
            }
          }
          for (let i = 0; i < blk.n; i++) push(buffer, blk.x, targets, blk.mask, i * blk.dim, i * SLOTS, i * SLOTS);
          samples += blk.n;
        }
      }

      // Gradient steps on the replay buffer.
      const before = net.layers.map((L) => Float32Array.from(L.w));
      let lossSum = 0;
      let gradSum = 0;
      let steps = 0;
      if (buffer.n >= cfg.batch) {
        const xb = new Float32Array(cfg.batch * dim);
        const tb = new Float32Array(cfg.batch * SLOTS);
        const mb = new Float32Array(cfg.batch * SLOTS);
        const d = new Float32Array(cfg.batch * SLOTS);
        for (let st = 0; st < cfg.stepsPerIter; st++) {
          for (let i = 0; i < cfg.batch; i++) {
            const j = batchRng.int(buffer.n);
            xb.set(buffer.x.subarray(j * dim, (j + 1) * dim), i * dim);
            tb.set(buffer.t.subarray(j * SLOTS, (j + 1) * SLOTS), i * SLOTS);
            mb.set(buffer.m.subarray(j * SLOTS, (j + 1) * SLOTS), i * SLOTS);
          }
          const out = net.forward(xb, cfg.batch);
          const loss = maskedSoftmaxXent(out, tb, mb, cfg.batch, SLOTS, d);
          if (!Number.isFinite(loss)) throw new Error(`non-finite loss at iteration ${iter}`);
          net.zeroGrad();
          net.backward(d);
          gradSum += opt.step();
          lossSum += loss;
          steps++;
        }
      }
      let delta = 0;
      net.layers.forEach((L, i) => {
        const b = before[i]!;
        for (let j = 0; j < L.w.length; j++) delta += (L.w[j]! - b[j]!) ** 2;
      });

      gamesDone += nGames;
      iter++;
      const entry: IterLog = {
        iter,
        stage,
        games: nGames,
        failed,
        capped,
        samples,
        buffer: buffer.n,
        loss: steps ? lossSum / steps : NaN,
        gradNorm: steps ? gradSum / steps : NaN,
        paramDelta: Math.sqrt(delta),
        learnedSeats,
        learnedWins,
        vsHeuristicSeats: vsH,
        vsHeuristicWins: vsHWins,
        meanTurns: turns / Math.max(1, nGames - failed),
        tradesPerGame: trades / Math.max(1, nGames - failed),
        epsilon,
        ms: Math.round(performance.now() - t0),
        seeds: specs.map((s) => s.seed),
      };
      appendFileSync(logPath, JSON.stringify(entry) + '\n');
      log(
        `[${cfg.runId}] it ${iter} ${stage} games ${gamesDone}/${total} loss ${entry.loss.toFixed(4)} |dW| ${entry.paramDelta.toFixed(3)} ` +
        `capped ${capped} vsH ${vsH ? (vsHWins / vsH).toFixed(3) : '-'} trades/g ${entry.tradesPerGame.toFixed(2)} ${entry.ms}ms`,
      );

      if (iter % cfg.checkpointEvery === 0 || gamesDone >= total) {
        const file = saveModel(net, { encoder: ENCODER_VERSION, run: cfg.runId, iter, games: gamesDone, seed: cfg.seed });
        const ckPath = join(cfg.outDir, `ckpt-${String(iter).padStart(4, '0')}.model.json`);
        atomicWrite(ckPath, JSON.stringify(file));
        if (stage === 'selfplay') checkpoints.push(ckPath);
        const ck: Checkpoint & { buffer: { n: number; head: number; x: string; t: string; m: string } } = {
          iter,
          gamesDone,
          model: file,
          optimizer: saveOptimizer(opt),
          leagueRng: [...leagueRng.s] as RngState,
          batchRng: [...batchRng.s] as RngState,
          checkpoints,
          buffer: {
            n: buffer.n,
            head: buffer.head,
            x: Buffer.from(buffer.x.buffer).toString('base64'),
            t: Buffer.from(buffer.t.buffer).toString('base64'),
            m: Buffer.from(buffer.m.buffer).toString('base64'),
          },
        };
        atomicWrite(latest, JSON.stringify(ck));
      }
      // Partial reproduction stops here; the checkpoint just written can be
      // compared byte for byte with the original run's checkpoint.
      if (opts.stopAfterIterations !== undefined && iter >= opts.stopAfterIterations) break;
    }
  } finally {
    await pool.close();
  }
  const final = saveModel(net, { encoder: ENCODER_VERSION, run: cfg.runId, iter, games: gamesDone, seed: cfg.seed });
  const modelPath = join(cfg.outDir, 'final.model.json');
  atomicWrite(modelPath, JSON.stringify(final));
  atomicWrite(join(cfg.outDir, 'manifest.json'), JSON.stringify({ runId: cfg.runId, modelId: final.id, iterations: iter, games: gamesDone, params: net.paramCount(), verifiedId: modelId(net) === final.id }, null, 2));
  return { modelPath, modelId: final.id };
}

function makeSpec(cfg: TrainConfig, stage: 'bootstrap' | 'selfplay', iter: number, k: number, rng: Rng, cur: ModelRef, cks: ModelRef[], epsilon: number): GameSpec {
  const n = Number(pickWeighted(rng, cfg.seatWeights as Record<string, number>));
  const board = pickWeighted(rng, cfg.boards);
  const styleNames = Object.keys(STYLES);
  const heuristic = (j: number): AgentSpec => {
    const style = styleNames[rng.int(styleNames.length)]!;
    return { kind: 'heuristic', id: `h-${style}-${j}`, params: STYLES[style]! };
  };
  const learned = (j: number, ref: ModelRef, eps: number, record: boolean): AgentSpec => ({
    kind: 'learned',
    id: `L-${ref.key}-${j}`,
    model: ref,
    params: { epsilon: eps, record },
  });
  const seats: AgentSpec[] = [];
  if (stage === 'bootstrap') {
    for (let j = 0; j < n; j++) seats.push(rng.float() < 0.06 ? { kind: 'random', id: `r-${j}` } : heuristic(j));
  } else {
    const mode = pickWeighted(rng, cfg.league as unknown as Record<string, number>);
    const nLearned = mode === 'self' ? n : 1 + rng.int(Math.max(1, Math.floor(n / 2)));
    for (let j = 0; j < n; j++) {
      if (j < nLearned) seats.push(learned(j, cur, epsilon, true));
      else if (mode === 'checkpoint' && cks.length) seats.push(learned(j, cks[rng.int(cks.length)]!, 0.02, false));
      else seats.push(rng.float() < 0.04 ? { kind: 'random', id: `r-${j}` } : heuristic(j));
    }
    rng.shuffle(seats);
  }
  return {
    gameId: `${cfg.runId}-i${iter}-g${k}`,
    seed: `train/${cfg.seed}/${iter}/${k}`,
    board,
    rules: 'classic-2025',
    turnCap: cfg.roundCap * n,
    seats,
    collect: { mode: stage, keep: stage === 'bootstrap' ? cfg.keepBootstrap : cfg.keepSelfplay },
  };
}
