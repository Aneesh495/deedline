// Audit complete, distinct arena workloads against their checked-in schedules.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { CampaignSummary } from '@deedline/arena';
import { checkManifest, gunzipLines, readBytes, readJson, sha256 } from '../packages/verifier/src/bundle.ts';
import type { Manifest } from '../packages/verifier/src/bundle.ts';
import { candidateRate, expandPlan, recordProblems, selectProbes } from '../packages/verifier/src/recompute.ts';
import type { PlanFile, RawRow } from '../packages/verifier/src/recompute.ts';
import { replayRecord } from '../packages/verifier/src/replay.ts';

type CampaignRow = RawRow & { cashDelta: number[] | null };

function sourceCommit(dir: string): string {
  const evidence = dirname(dir);
  const sourceRecord = join(evidence, 'SOURCE_INPUTS.json');
  if (existsSync(sourceRecord)) {
    const manifest = readJson<Manifest>(evidence, 'MANIFEST.json');
    checkManifest(evidence, manifest);
    const source = readJson<{ commit: string; dirty: boolean }>(evidence, 'SOURCE_INPUTS.json');
    if (source.dirty) throw new Error(`${dir} records dirty source`);
    return source.commit;
  }
  return readFileSync(join(dir, 'source-commit.txt'), 'utf8').trim();
}

function committedFile(commit: string, path: string): Buffer {
  return execFileSync('git', ['show', `${commit}:${path}`], { maxBuffer: 16 * 1024 * 1024 });
}

function rotationCheck(rows: RawRow[]) {
  const outcomes = new Map<string, Set<string>>();
  for (const row of rows) {
    const outcomesForSeed = outcomes.get(row.cluster) ?? new Set<string>();
    outcomesForSeed.add(JSON.stringify([row.record.status, row.record.winner, row.record.turns]));
    outcomes.set(row.cluster, outcomesForSeed);
  }
  const inconsistent = [...outcomes.values()].filter((x) => x.size !== 1).length;
  const completed = rows.filter((r) => r.record.status === 'finished');
  const wins = completed.filter((r) => r.record.winner === r.candidateSeat).length;
  return { checkedClusters: outcomes.size, inconsistent, wins, completed: completed.length, pass: inconsistent === 0 && completed.length >= 100 && wins * 4 === completed.length };
}

function audit(dir: string, allSeeds: Set<string>, allGames: Set<string>) {
  const source = sourceCommit(dir);
  const raw = readJson<CampaignSummary>(dir, 'campaign.json');
  if (!/^[a-f0-9]{40}$/.test(source) || !/^[a-z0-9-]+$/.test(raw.plan) || raw.schema !== 'deedline.campaign/1') {
    throw new Error(`unrecognized campaign identity in ${dir}`);
  }
  const planBytes = committedFile(source, `plans/${raw.plan}.json`);
  const plan = JSON.parse(planBytes.toString('utf8')) as PlanFile;
  if (plan.id !== raw.plan || raw.planSha256 !== sha256(planBytes) || raw.clusterLimit !== null ||
      raw.failures.length || raw.completedRecords !== raw.requested) throw new Error(`campaign is not a complete frozen workload: ${dir}`);
  for (const [key, model] of Object.entries(plan.models)) {
    const observed = raw.models[key];
    if (!observed || model.id !== observed.id || observed.sha256 !== sha256(committedFile(source, model.path))) {
      throw new Error(`model ${key} differs from declared source`);
    }
  }

  const schedule = expandPlan(plan);
  if (schedule.size !== raw.requested) throw new Error(`schedule size differs for ${plan.id}`);
  const probes = new Set(selectProbes([...schedule.keys()], plan.id, 61, 12, sha256));
  const resultByMatchup = new Map<string, CampaignRow[]>(plan.matchups.map((m) => [m.id, []]));
  const seeds = new Set<string>();
  let checkedProbes = 0;
  let replayedCommands = 0;
  let finished = 0;

  for (const shard of raw.files) {
    const bytes = readBytes(dir, shard.path);
    const lines = gunzipLines(bytes, shard.path);
    if (sha256(bytes) !== shard.sha256 || bytes.length !== shard.bytes || lines.length !== shard.games) {
      throw new Error(`wrong digest, size or record count for ${shard.path}`);
    }
    for (const line of lines) {
      const row = JSON.parse(line) as CampaignRow;
      const id = row.record.gameId;
      const expected = schedule.get(id);
      if (!expected || allGames.has(id) || expected.matchup !== shard.matchup || row.matchup !== shard.matchup) {
        throw new Error(`unexpected, duplicate or misplaced record ${id}`);
      }
      const problems = recordProblems(row, expected);
      if (row.record.rules !== 'classic-2025' || problems.length || row.cluster !== expected.cluster || row.record.actions?.length !== row.record.commands) {
        throw new Error(`invalid arena record ${id}: ${problems.join(', ')}`);
      }
      schedule.delete(id);
      allGames.add(id);
      seeds.add(row.record.seed);
      if (row.record.status === 'finished') finished++;
      if (probes.has(id)) {
        const replay = replayRecord(row.record, row.cashDelta, row.turnCap);
        if (!replay.ok) throw new Error(`${id}: ${replay.problems.join(', ')}`);
        checkedProbes++;
        replayedCommands += replay.commands;
      }
      delete row.record.actions;
      resultByMatchup.get(row.matchup)!.push(row);
    }
  }
  if (schedule.size || checkedProbes !== probes.size) throw new Error(`incomplete records or replay probes for ${plan.id}`);
  for (const seed of seeds) {
    if (allSeeds.has(seed)) throw new Error(`seed reused across workloads: ${seed}`);
    allSeeds.add(seed);
  }

  const matchups = plan.matchups.map(matchup => {
    const rows = resultByMatchup.get(matchup.id)!;
    const rate = candidateRate(rows, new Map(), 4000, `audit/${plan.id}/${matchup.id}`);
    const capped = rows.filter((row) => row.record.status === 'capped').length;
    const freshRotationCheck = plan.id === 'heads-up-switch-v1' && matchup.id === 'rotation-control';
    const primary = plan.id === 'heads-up-switch-v1' && matchup.id === 'learned-at-two';
    return {
      id: matchup.id, ...rate, capped,
      ...(freshRotationCheck ? { rotation: rotationCheck(rows) } : {}),
      ...(primary ? { threshold: 0.28, pass: rate.lo > 0.28 } : {}),
    };
  });
  return { source, id: plan.id, planSha256: raw.planSha256, attempted: raw.requested, finished, capped: raw.requested - finished, checkedProbes, replayedCommands, matchups };
}

const usage = 'usage: audit-headless.ts <campaign-directory> [...]';
const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(usage);
  process.exit(0);
}
const dirs = args.map((d) => resolve(d));

// Report failures on one line instead of printing a Node stack trace.
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

if (!dirs.length) fail(usage);
for (const [i, dir] of dirs.entries()) {
  if (!existsSync(dir)) fail(`campaign directory ${args[i]} does not exist`);
}

const allSeeds = new Set<string>();
const allGames = new Set<string>();
let campaigns: ReturnType<typeof audit>[];
try {
  campaigns = dirs.map((dir) => audit(dir, allSeeds, allGames));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
const finished = campaigns.reduce((total, r) => total + r.finished, 0);
console.log(JSON.stringify({
  schema: 'deedline.headless-audit/1', distinctGames: allGames.size, distinctSeedClusters: allSeeds.size, finished, campaigns,
}, null, 2));
