import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { CampaignSummary } from '@deedline/arena';
import { executeCampaign, loadPlan, planSpecs, readRows, sha256File } from '@deedline/arena';
import { Rng } from '@deedline/engine';
import type { GameRecord } from '@deedline/agents';
import { replayRecord } from '../packages/verifier/src/replay.ts';
import { sha256 } from '../packages/verifier/src/bundle.ts';

const planPath = 'plans/auction-ablation-v1.json';
const usage = 'usage: auction-study.ts --out <dir> [--report-only]';
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(usage);
  process.exit(0);
}

// Report failures on one line instead of printing a Node stack trace.
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const outAt = args.indexOf('--out');
const reportOnly = args.includes('--report-only');
if (outAt < 0 || !args[outAt + 1]) fail(usage);
try {
  const out = resolve(args[outAt + 1]!);
  const currentCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const commitPath = join(out, 'source-commit.txt');

  if (!reportOnly) {
    if (existsSync(out)) throw new Error('choose a fresh output directory');
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
    if (dirty) throw new Error('start the study from a clean checkout');
    await executeCampaign(planPath, out, { workers: 2 });
    writeFileSync(commitPath, currentCommit + '\n', { flag: 'wx' });
  }
  const commit = readFileSync(commitPath, 'utf8').trim();
  if (commit !== currentCommit) throw new Error(`study source is ${commit}; check out that commit before recomputing`);
  const plan = loadPlan(planPath);
  const campaign = JSON.parse(readFileSync(join(out, 'campaign.json'), 'utf8')) as CampaignSummary;
  if (campaign.plan !== plan.id || campaign.planSha256 !== sha256File(planPath) || campaign.clusterLimit !== null) {
    throw new Error('campaign did not use the full frozen plan');
  }
  for (const shard of campaign.files) {
    if (sha256File(join(out, shard.path)) !== shard.sha256) throw new Error(`shard digest mismatch for ${shard.matchup}`);
  }
  const schedule = new Map(planSpecs(plan).map((item) => [item.spec.gameId, item]));
  const rows = readRows(out, campaign);
  if (campaign.requested !== schedule.size || campaign.failures.length || rows.length !== schedule.size || campaign.completedRecords !== rows.length) {
    throw new Error(`expected all ${schedule.size} scheduled records; got ${rows.length} with ${campaign.failures.length} errors`);
  }

  const seen = new Set<string>();
  for (const row of rows) {
    const game = row.record as GameRecord;
    const expected = schedule.get(game.gameId);
    if (!expected || seen.has(game.gameId) || expected.cluster !== row.cluster || expected.rotation !== row.candidateSeat || expected.matchup.id !== row.matchup || game.seed !== expected.spec.seed || game.board !== expected.spec.board || game.rules !== expected.spec.rules || row.turnCap !== expected.spec.turnCap) {
      throw new Error(`record differs from the schedule: ${game.gameId}`);
    }
    if (row.rotation !== expected.rotation || game.seats.length !== expected.spec.seats.length || game.seats.some((seat, k) => seat.seat !== k || seat.agent !== expected.spec.seats[k]!.id || seat.kind !== expected.spec.seats[k]!.kind)) {
      throw new Error(`seat assignments differ from the schedule: ${game.gameId}`);
    }
    if (game.status === 'capped' ? game.winner !== null : game.status !== 'finished' || game.winner === null) {
      throw new Error(`inconsistent game result: ${game.gameId}`);
    }
    seen.add(game.gameId);
  }

  const arms = plan.matchups.map((m) => {
    const clusters = new Map<string, number>();
    let finished = 0;
    let auctionSpend = 0;
    let auctionWins = 0;
    let ranks = 0;
    let allBids = 0;
    const records = rows.filter((x) => x.matchup === m.id);
    for (const row of records) {
      const game = row.record as GameRecord;
      const seat = row.candidateSeat;
      const stats = game.perSeat[seat]!;
      const won = game.winner === seat && game.status === 'finished' ? 1 : 0;
      clusters.set(row.cluster, (clusters.get(row.cluster) ?? 0) + won);
      if (game.status === 'finished') finished++;
      auctionSpend += stats.auctionSpend;
      auctionWins += stats.auctionWins;
      ranks += game.ranks[seat]!;
      allBids += game.actions?.filter(({ seat: actor, a }) => actor === seat && a.t === 'bid').length ?? 0;
    }
    const units = [...clusters.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, wins]) => wins / m.players);
    const probes = records.map((row) => ({
      row, key: sha256(`${campaign.planSha256}/${(row.record as GameRecord).gameId}`),
    })).sort((a, b) => a.key.localeCompare(b.key)).slice(0, 12);
    let replayedCommands = 0;
    for (const { row } of probes) {
      const game = row.record as GameRecord;
      const replay = replayRecord(game, row.cashDelta, row.turnCap);
      if (!replay.ok) throw new Error(`${game.gameId}: ${replay.problems.join('; ')}`);
      replayedCommands += replay.commands;
    }
    const n = records.length;
    return {
      id: m.id,
      units,
      attempts: n,
      finished,
      capped: n - finished,
      winRate: units.reduce((total, value) => total + value, 0) / units.length,
      meanRank: ranks / n,
      auctionSpendPerGame: auctionSpend / n,
      auctionWinsPerGame: auctionWins / n,
      bidsPerGame: allBids / n,
      replayedGames: probes.length,
      replayedCommands,
    };
  });

  const [control, ablated] = arms;
  if (!control || !ablated) throw new Error('the study needs both frozen arms');
  const random = new Rng('auction-ablation-v1/bootstrap');
  const draws: number[] = [];
  function sample(xs: number[]): number {
    let total = 0;
    for (let i = 0; i < xs.length; i++) total += random.pick(xs);
    return total / xs.length;
  }
  for (let i = 0; i < 10_000; i++) draws.push(sample(control.units) - sample(ablated.units));
  draws.sort((a, b) => a - b);
  const lower = draws[250]!;
  const report = {
    schema: 'deedline.auction-study/1', commit, planSha256: campaign.planSha256,
    arms: arms.map(({ units, ...arm }) => ({ ...arm, clusters: units.length })),
    primary: { difference: control.winRate - ablated.winRate, lower, upper: draws[9750]!, threshold: 0.02, pass: lower > 0.02 },
  };
  writeFileSync(join(out, 'auction-study.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
