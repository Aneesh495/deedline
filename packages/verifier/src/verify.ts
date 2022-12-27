// Evidence verification. Each check either passes or records the reason it
// failed; the verdict is "pass" only when every required check passes for
// the bundle's profile. Nothing in the bundle that claims a result (pass
// flags, summary numbers, acceptance statuses) is trusted: those claims are
// compared against values recomputed here, and a disagreement is a failure.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { TrainConfig } from '@deedline/arena';
import { train } from '@deedline/arena';
import { loadModel, modelId } from '@deedline/nn';
import type { ModelFile } from '@deedline/nn';
import type { Manifest } from './bundle.ts';
import { VerifyError, checkManifest, gunzipLines, readBytes, readJson, sha256 } from './bundle.ts';
import type { ExpectedGame, PlanFile, RawRow } from './recompute.ts';
import { candidateRate, expandPlan, recordProblems, selectProbes } from './recompute.ts';
import type { WalkthroughEvidence } from './replay.ts';
import { replayRecord, verifyWalkthrough } from './replay.ts';
import { rerunGame } from './rerun.ts';

export interface CheckResult {
  name: string;
  gate: string[];
  ok: boolean;
  detail: string;
  problems: string[];
}

export interface VerifyOptions {
  evidence: string;
  /** Trusted source checkout to compare against (default: current directory). */
  source: string;
  /** Expected executable commit; default is the trusted checkout's HEAD. */
  expectCommit?: string;
  /** Games re-executed with their agents per matchup (0 disables). */
  rerunPerMatchup?: number;
  /** Re-train this many iterations of every run and compare checkpoints (0 disables). */
  retrainIterations?: number;
  log?: (s: string) => void;
}

export interface VerifyReport {
  schema: 'deedline.verify/1';
  evidence: string;
  profile: string;
  commit: string;
  verdict: 'pass' | 'fail' | 'diagnostic';
  checks: CheckResult[];
  recomputed: Record<string, unknown>;
}

interface SourceInputs {
  schema: 'deedline.source/1';
  commit: string;
  dirty: boolean;
  files: { path: string; sha256: string }[];
}

interface CampaignJson {
  schema: string;
  plan: string;
  planSha256: string;
  requested: number;
  completedRecords: number;
  failures: { gameId: string; error: string }[];
  clusterLimit: number | null;
  files: { matchup: string; path: string; games: number; sha256: string; bytes: number }[];
  models: Record<string, { path: string; id: string; sha256: string }>;
}

interface AcceptanceJson {
  schema: string;
  profile: string;
  runId: string;
  claims: { h1?: { rate: number; lo: number; pass: boolean }; completed?: number };
  gates: Record<string, { status: string; evidence: string[] }>;
}

function finiteDeep(x: unknown, path: string, out: string[]): void {
  if (typeof x === 'number' && !Number.isFinite(x)) out.push(`${path} is not finite`);
  else if (Array.isArray(x)) x.forEach((v, i) => finiteDeep(v, `${path}[${i}]`, out));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) finiteDeep(v, `${path}.${k}`, out);
}

function gitHead(root: string): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
}

export async function verify(o: VerifyOptions): Promise<VerifyReport> {
  const log = o.log ?? (() => { });
  const ev = resolve(o.evidence);
  const src = resolve(o.source);
  const checks: CheckResult[] = [];
  const recomputed: Record<string, unknown> = {};
  const add = (name: string, gate: string[], fn: () => string | void): void => {
    try {
      const detail = fn() ?? '';
      checks.push({ name, gate, ok: true, detail, problems: [] });
      log(`ok    ${name} ${detail}`);
    } catch (e) {
      const problems = e instanceof AggregateError ? e.errors.map((x) => String((x as Error).message ?? x)) : [(e as Error).message];
      checks.push({ name, gate, ok: false, detail: problems[0] ?? '', problems: problems.slice(0, 50) });
      log(`FAIL  ${name}: ${problems.slice(0, 3).join(' | ')}`);
    }
  };
  const fail = (problems: string[], max = 50): void => {
    if (problems.length) throw new AggregateError(problems.slice(0, max).map((p) => new Error(p)), problems[0]);
  };

  let manifest: Manifest | null = null;
  add('manifest-integrity', ['G16'], () => {
    manifest = readJson<Manifest>(ev, 'MANIFEST.json');
    const r = checkManifest(ev, manifest);
    return `${r.files} files, ${r.bytes} bytes`;
  });
  const profile = (manifest as Manifest | null)?.profile ?? 'unknown';
  const full = profile === 'full';

  // Source identity against the trusted checkout, not the bundle's own word.
  let commit = 'unknown';
  add('source-identity', ['G16'], () => {
    const si = readJson<SourceInputs>(ev, 'SOURCE_INPUTS.json');
    const expected = o.expectCommit ?? gitHead(src);
    if (!expected) throw new VerifyError('source', 'no expected commit: pass --expect-commit or run inside a git checkout');
    commit = si.commit;
    const problems: string[] = [];
    if (si.commit !== expected) problems.push(`bundle was produced from ${si.commit.slice(0, 12)}, expected ${expected.slice(0, 12)}`);
    if (si.dirty) problems.push('bundle was produced from a dirty working tree');
    let checked = 0;
    for (const f of si.files) {
      const p = join(src, f.path);
      if (!existsSync(p)) {
        problems.push(`source file ${f.path} is not in the trusted checkout`);
        continue;
      }
      if (sha256(readFileSync(p)) !== f.sha256) problems.push(`source file ${f.path} differs from the trusted checkout`);
      checked++;
    }
    if (si.files.length < 50) problems.push(`only ${si.files.length} source files listed`);
    fail(problems);
    return `${checked} source files match ${expected.slice(0, 12)}`;
  });

  // Plan, models and campaign rows.
  let plan: PlanFile | null = null;
  let camp: CampaignJson | null = null;
  let rows: RawRow[] = [];
  let expected = new Map<string, ExpectedGame>();
  add('plan-identity', ['G11', 'G16'], () => {
    camp = readJson<CampaignJson>(ev, 'campaign/campaign.json');
    const trustedPlanPath = join(src, 'plans', `${camp.plan}.json`);
    if (!existsSync(trustedPlanPath)) throw new VerifyError('plan', `plan ${camp.plan} is not in the trusted checkout`);
    const bytes = readFileSync(trustedPlanPath);
    if (sha256(bytes) !== camp.planSha256) throw new VerifyError('plan', 'campaign ran a plan that differs from the trusted plan file');
    plan = JSON.parse(bytes.toString('utf8')) as PlanFile;
    if (full && camp.clusterLimit !== null) throw new VerifyError('plan', `full profile ran with a cluster limit of ${camp.clusterLimit}`);
    return `${camp.plan} ${camp.planSha256.slice(0, 12)}`;
  });

  add('model-identity', ['G10', 'G16'], () => {
    if (!plan || !camp) throw new VerifyError('models', 'plan unavailable');
    const problems: string[] = [];
    for (const [key, m] of Object.entries(plan.models)) {
      const p = join(src, m.path);
      if (!existsSync(p)) {
        problems.push(`model ${key} missing at ${m.path}`);
        continue;
      }
      const file = JSON.parse(readFileSync(p, 'utf8')) as ModelFile;
      let contentId: string;
      try {
        contentId = modelId(loadModel(file));
      } catch (e) {
        problems.push(`model ${key} does not load: ${(e as Error).message}`);
        continue;
      }
      if (contentId !== m.id) problems.push(`model ${key}: plan id ${m.id.slice(0, 12)} but content id ${contentId.slice(0, 12)}`);
      const used = camp.models[key];
      if (!used) problems.push(`campaign did not record model ${key}`);
      else if (used.id !== contentId) problems.push(`campaign used model id ${used.id.slice(0, 12)} for ${key}, content is ${contentId.slice(0, 12)}`);
    }
    fail(problems);
    return `${Object.keys(plan.models).length} models verified by content`;
  });

  add('campaign-rows', ['G11'], () => {
    if (!plan || !camp) throw new VerifyError('campaign', 'plan unavailable');
    const limit = camp.clusterLimit;
    const p2: PlanFile = limit ? { ...plan, matchups: plan.matchups.map((m) => ({ ...m, clusters: Math.min(m.clusters, limit) })) } : plan;
    expected = expandPlan(p2);
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const f of camp.files) {
      const buf = readBytes(ev, join('campaign', f.path));
      if (sha256(buf) !== f.sha256) problems.push(`${f.path}: content hash differs from campaign.json`);
      const lines = gunzipLines(buf, f.path);
      if (lines.length !== f.games) problems.push(`${f.path}: ${lines.length} rows, campaign.json says ${f.games}`);
      for (const line of lines) {
        let row: RawRow;
        try {
          row = JSON.parse(line) as RawRow;
        } catch {
          problems.push(`${f.path}: unparsable row`);
          continue;
        }
        const id = row.record?.gameId;
        if (seen.has(id)) problems.push(`duplicate record ${id}`);
        seen.add(id);
        const exp = expected.get(id);
        if (!exp) {
          problems.push(`record ${id} is not in the plan`);
          continue;
        }
        if (row.matchup !== exp.matchup) problems.push(`record ${id} filed under ${row.matchup}`);
        for (const pr of recordProblems(row, exp)) problems.push(`${id}: ${pr}`);
        rows.push(row);
      }
    }
    const failed = new Set(camp.failures.map((x) => x.gameId));
    for (const id of expected.keys()) if (!seen.has(id) && !failed.has(id)) problems.push(`planned game ${id} has neither a record nor a failure entry`);
    for (const id of failed) if (seen.has(id)) problems.push(`game ${id} is both recorded and failed`);
    fail(problems);
    const finished = rows.filter((r) => r.record.status === 'finished').length;
    recomputed.attempted = expected.size;
    recomputed.records = rows.length;
    recomputed.finished = finished;
    recomputed.failed = failed.size;
    return `${rows.length}/${expected.size} records, ${finished} finished, ${failed.size} failed`;
  });

  add('workload', ['G11'], () => {
    const finished = rows.filter((r) => r.record.status === 'finished').length;
    const need = full ? 10_000 : 1;
    if (finished < need) throw new VerifyError('workload', `${finished} finished games, need ${need}`);
    return `${finished} finished games (requirement ${need})`;
  });

  add('replay-probes', ['G08', 'G11', 'G16'], () => {
    if (!plan) throw new VerifyError('replay', 'plan unavailable');
    const rule = (plan as PlanFile & { probes?: { modulus: number; perMatchup: number } }).probes ?? { modulus: 61, perMatchup: 2 };
    const byId = new Map(rows.map((r) => [r.record.gameId, r]));
    const ids = selectProbes([...byId.keys()], plan.id, rule.modulus, rule.perMatchup, sha256);
    const problems: string[] = [];
    let commands = 0;
    let rent = 0;
    for (const id of ids) {
      const row = byId.get(id)!;
      const out = replayRecord(row.record, (row as RawRow & { cashDelta?: number[] | null }).cashDelta ?? null, row.turnCap);
      commands += out.commands;
      rent += out.rentChecks;
      for (const p of out.problems) problems.push(`${id}: ${p}`);
    }
    if (ids.length === 0) problems.push('no probes selected');
    fail(problems);
    recomputed.probes = { games: ids.length, commands, rentChecks: rent };
    return `${ids.length} games, ${commands} commands, ${rent} rent charges recomputed`;
  });

  if ((o.rerunPerMatchup ?? 1) > 0) {
    add('agent-reexecution', ['G10', 'G16'], () => {
      if (!plan) throw new VerifyError('rerun', 'plan unavailable');
      const per = o.rerunPerMatchup ?? 1;
      const problems: string[] = [];
      let n = 0;
      const byMatchup = new Map<string, RawRow[]>();
      for (const r of rows) byMatchup.set(r.matchup, [...(byMatchup.get(r.matchup) ?? []), r]);
      for (const [m, list] of byMatchup) {
        const chosen = list
          .map((r) => ({ r, h: sha256(`rerun/${plan!.id}/${r.record.gameId}`) }))
          .sort((a, b) => a.h.localeCompare(b.h))
          .slice(0, per);
        for (const { r } of chosen) {
          const out = rerunGame(src, plan, r);
          n++;
          for (const p of out) problems.push(`${m} ${r.record.gameId}: ${p}`);
        }
      }
      fail(problems);
      return `${n} games re-executed with their agents and models produced identical final states`;
    });
  }

  add('endpoints', ['G11', 'G12'], () => {
    if (!plan || !camp) throw new VerifyError('endpoints', 'campaign unavailable');
    const failedBy = (ids: string[]) => {
      const m = new Map<string, number>();
      for (const f of camp!.failures) {
        const [mid, c] = f.gameId.split('/');
        if (ids.includes(mid!)) m.set(`${plan!.seedGroup}/${mid}/${c}`, (m.get(`${plan!.seedGroup}/${mid}/${c}`) ?? 0) + 1);
      }
      return m;
    };
    const E = (plan as PlanFile & { endpoints?: { h1Matchups: string[]; h1LowerBound: number; h1FairShare: number; calibrationMatchup: string } }).endpoints ?? {
      h1Matchups: ['p4-L-A', 'p4-L-B', 'p4-L-C'],
      h1LowerBound: 0.28,
      h1FairShare: 0.25,
      calibrationMatchup: 'p4-tuned-self',
    };
    const per: Record<string, unknown> = {};
    for (const m of plan.matchups) {
      const rs = rows.filter((r) => r.matchup === m.id);
      if (!rs.length) continue;
      per[m.id] = candidateRate(rs, failedBy([m.id]), 2000, `verify/${m.id}`);
    }
    const h1Rows = rows.filter((r) => E.h1Matchups.includes(r.matchup));
    const h1 = candidateRate(h1Rows, failedBy(E.h1Matchups), 4000, 'verify/h1');
    const runs = E.h1Matchups.map((id) => ({ id, rate: (per[id] as { rate: number } | undefined)?.rate ?? NaN }));
    const h1Pass = h1.games > 0 && h1.lo > E.h1LowerBound && runs.every((x) => x.rate > E.h1FairShare);
    const cal = per[E.calibrationMatchup] as { lo: number; hi: number } | undefined;
    recomputed.matchups = per;
    recomputed.h1 = { ...h1, runs, pass: h1Pass };
    recomputed.calibration = cal ? { ...cal, pass: cal.lo <= 0.25 && cal.hi >= 0.25 } : null;
    // Compare what the bundle claims with the recomputation.
    const acc = readJson<AcceptanceJson>(ev, 'ACCEPTANCE.json');
    const problems: string[] = [];
    finiteDeep(acc, 'ACCEPTANCE', problems);
    const c = acc.claims.h1;
    if (!c) problems.push('acceptance makes no H1 claim');
    else {
      if (Math.abs(c.rate - h1.rate) > 1e-9) problems.push(`claimed H1 rate ${c.rate} != recomputed ${h1.rate}`);
      if (Math.abs(c.lo - h1.lo) > 0.01) problems.push(`claimed H1 lower bound ${c.lo} differs from recomputed ${h1.lo.toFixed(4)}`);
      if (c.pass !== h1Pass) problems.push(`claimed H1 ${c.pass ? 'pass' : 'fail'} but recomputation says ${h1Pass ? 'pass' : 'fail'}`);
    }
    if (acc.claims.completed !== undefined && acc.claims.completed !== rows.filter((r) => r.record.status === 'finished').length) problems.push('claimed completed games differ from the records');
    fail(problems);
    return `H1 pooled ${h1.rate.toFixed(4)} [${h1.lo.toFixed(4)}, ${h1.hi.toFixed(4)}] over ${h1.clusters} clusters: ${h1Pass ? 'criterion met' : 'criterion not met'}`;
  });

  add('walkthrough', ['G09', 'G13'], () => {
    const w = readJson<WalkthroughEvidence>(ev, 'live/walkthrough.json');
    const out = verifyWalkthrough(w);
    fail(out.problems);
    for (const s of w.screenshots) readBytes(ev, s);
    recomputed.walkthrough = out.milestones;
    return `${w.entries.length} journal entries replayed, ${w.messages.length} client messages checked, ${w.screenshots.length} screenshots present`;
  });

  add('training', ['G10'], () => {
    if (!plan) throw new VerifyError('training', 'plan unavailable');
    const problems: string[] = [];
    for (const [key, m] of Object.entries(plan.models)) {
      const dir = join('training', key);
      const man = readJson<{ modelId: string; games: number; iterations: number }>(ev, join(dir, 'manifest.json'));
      if (man.modelId !== m.id) problems.push(`${key}: training produced ${man.modelId.slice(0, 12)}, plan evaluates ${m.id.slice(0, 12)}`);
      const lines = readBytes(ev, join(dir, 'train-log.jsonl')).toString('utf8').trim().split('\n').map((l) => JSON.parse(l) as { loss: number | null; paramDelta: number; games: number; stage: string });
      const stepped = lines.filter((l) => l.loss !== null);
      if (lines.length !== man.iterations) problems.push(`${key}: log has ${lines.length} iterations, manifest ${man.iterations}`);
      if (stepped.some((l) => !Number.isFinite(l.loss!) || !(l.paramDelta > 0))) problems.push(`${key}: non-finite loss or unchanged parameters in some iteration`);
      const games = lines.reduce((a, l) => a + l.games, 0);
      if (games !== man.games) problems.push(`${key}: logged games ${games} != manifest ${man.games}`);
      if (full && games < 6000) problems.push(`${key}: ${games} training games, full profile requires 6000`);
      if (!lines.some((l) => l.stage === 'selfplay')) problems.push(`${key}: no self-play stage`);
      const cfg = readJson<{ seed: string }>(ev, join(dir, 'config.json'));
      if (!cfg.seed) problems.push(`${key}: no seed in config`);
    }
    const seeds = Object.keys(plan.models).map((k) => readJson<{ seed: string }>(ev, join('training', k, 'config.json')).seed);
    if (new Set(seeds).size !== seeds.length) problems.push('training runs share a seed');
    if (full && seeds.length < 3) problems.push('fewer than three independent training runs');
    fail(problems);
    return `${seeds.length} runs with distinct seeds, parameters changed every stepped iteration`;
  });

  if (o.retrainIterations && o.retrainIterations > 0) {
    // Bounded re-training: the first iterations of each run are repeated from
    // the recorded configuration and must reproduce the saved checkpoint.
    const problems: string[] = [];
    let detail = '';
    try {
      if (!plan) throw new Error('plan unavailable');
      for (const key of Object.keys((plan as PlanFile).models)) {
        const cfg = JSON.parse(readFileSync(join(src, 'models', 'training', key, 'config.json'), 'utf8')) as TrainConfig;
        const ckptName = `ckpt-${String(o.retrainIterations).padStart(4, '0')}.model.json`;
        const saved = JSON.parse(readFileSync(join(src, 'models', 'training', key, ckptName), 'utf8')) as ModelFile;
        const dir = mkdtempSync(join(tmpdir(), `dl-retrain-${key}-`));
        try {
          await train({ ...cfg, outDir: dir, workers: Math.max(1, Math.min(cfg.workers, 7)) }, { log: () => { }, stopAfterIterations: o.retrainIterations });
          const again = JSON.parse(readFileSync(join(dir, ckptName), 'utf8')) as ModelFile;
          if (again.id !== saved.id) problems.push(`${key}: retrained checkpoint ${again.id.slice(0, 12)} != saved ${saved.id.slice(0, 12)}`);
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      }
      detail = `${Object.keys((plan as PlanFile).models).length} runs reproduced their iteration-${o.retrainIterations} checkpoint exactly`;
    } catch (e) {
      problems.push((e as Error).message);
    }
    checks.push({ name: 'training-reproduction', gate: ['G10'], ok: problems.length === 0, detail: problems[0] ?? detail, problems });
    log(`${problems.length ? 'FAIL ' : 'ok   '} training-reproduction ${problems[0] ?? detail}`);
  }

  add('tests', ['G02', 'G03', 'G04', 'G05', 'G06', 'G07'], () => {
    const t = readJson<{ numTotalTests: number; numFailedTests: number; numPendingTests: number; success: boolean }>(ev, 'tests/vitest.json');
    if (t.numFailedTests !== 0 || !t.success) throw new VerifyError('tests', `${t.numFailedTests} failing tests`);
    if (t.numPendingTests > 0 && full) throw new VerifyError('tests', `${t.numPendingTests} skipped tests in a full run`);
    if (t.numTotalTests < 100) throw new VerifyError('tests', `only ${t.numTotalTests} tests ran`);
    return `${t.numTotalTests} tests passed`;
  });

  add('stress', ['G15'], () => {
    const s = readJson<{ rooms: number; finished: number; invariantFailures: number; leaks: number; reconnects: number; minutes: number; errors: number; restarts: number; restoredRooms: number }>(ev, 'stress/stress.json');
    const problems: string[] = [];
    if (s.invariantFailures) problems.push(`${s.invariantFailures} invariant failures`);
    if (s.leaks) problems.push(`${s.leaks} privacy leaks`);
    if (s.errors) problems.push(`${s.errors} server errors`);
    if (s.finished < s.rooms) problems.push(`${s.rooms - s.finished} rooms did not finish`);
    if (s.restarts > 0 && s.restoredRooms < 1) problems.push('restart restored no rooms');
    if (full && s.minutes < 10) problems.push(`stress ran ${s.minutes} minutes, full profile requires 10`);
    if (s.reconnects < 1) problems.push('no reconnects exercised');
    fail(problems);
    return `${s.rooms} rooms, ${s.reconnects} reconnects, ${s.restarts} restarts over ${s.minutes} minutes`;
  });

  add('acceptance-consistency', ['G16'], () => {
    const acc = readJson<AcceptanceJson>(ev, 'ACCEPTANCE.json');
    const problems: string[] = [];
    if (acc.profile !== profile) problems.push(`acceptance profile ${acc.profile} != manifest profile ${profile}`);
    for (const [g, v] of Object.entries(acc.gates)) {
      if (!['passed', 'failed', 'blocked', 'unverified'].includes(v.status)) problems.push(`gate ${g} has status ${v.status}`);
      for (const e of v.evidence) if (!e.startsWith('docs/') && !e.startsWith('packages/') && !e.startsWith('plans/') && !existsSync(join(ev, e))) problems.push(`gate ${g} cites missing evidence ${e}`);
    }
    // A gate claimed passed must not rest on a check that failed here.
    const failedGates = new Set(checks.filter((c) => !c.ok).flatMap((c) => c.gate));
    for (const [g, v] of Object.entries(acc.gates)) if (v.status === 'passed' && failedGates.has(g)) problems.push(`gate ${g} is claimed passed but its verification failed`);
    fail(problems);
    return `${Object.keys(acc.gates).length} gate claims consistent`;
  });

  const required = full
    ? checks.map((c) => c.name)
    : checks.map((c) => c.name).filter((n) => n !== 'workload');
  const ok = checks.filter((c) => required.includes(c.name)).every((c) => c.ok);
  // A diagnostic bundle can be internally sound but never counts as acceptance.
  const verdict = !ok ? 'fail' : full ? 'pass' : 'diagnostic';
  return { schema: 'deedline.verify/1', evidence: ev, profile, commit, verdict, checks, recomputed };
}

export function readSourceFile(src: string, rel: string): string {
  return readFileSync(join(src, rel), 'utf8');
}
