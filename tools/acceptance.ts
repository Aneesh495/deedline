// Acceptance campaign: produces a complete evidence bundle for one source
// commit, then verifies it with the separate verifier and runs the semantic
// negative controls. Writes nothing outside evidence/<RUN_ID>/.
//
//   node tools/acceptance.ts --run-id R1 --profile full|diag [--workers 7] [--stress-minutes 12]
//
// The full profile refuses to run from a dirty tree, from a commit that is
// not on the remote, or into an existing evidence directory. The diag
// profile runs a reduced plan and its bundle can never verify as accepted.

import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, relative, resolve } from 'node:path';
import { executeCampaign, loadPlan, writeSummary } from '../packages/arena/src/index.ts';
import { BUILTIN_BOARDS, RULE_PROFILES, hashValue } from '../packages/engine/src/index.ts';

const argv = process.argv.slice(2);
const opt = (k: string, d?: string): string | undefined => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const runId = opt('run-id');
const profile = opt('profile', 'diag')!;
const workers = Number(opt('workers', String(Math.max(1, Math.min(7, os.cpus().length - 1)))));
if (!runId || !/^[A-Za-z0-9._-]{1,64}$/.test(runId)) {
  console.error('usage: acceptance.ts --run-id <id> --profile full|diag');
  process.exit(2);
}
if (profile !== 'full' && profile !== 'diag') {
  console.error(`unknown profile ${profile}; declared profiles are full and diag`);
  process.exit(2);
}
const full = profile === 'full';
const root = resolve('.');
const out = resolve('evidence', full ? runId : `diag-${runId}`);
if (existsSync(out)) {
  console.error(`evidence directory ${relative(root, out)} already exists; choose a new RUN_ID`);
  process.exit(2);
}

const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
const commit = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain', '--untracked-files=no') !== '';
if (full) {
  if (dirty) {
    console.error('full acceptance needs a clean working tree');
    process.exit(2);
  }
  let onRemote = false;
  try {
    onRemote = git('branch', '-r', '--contains', commit).length > 0;
  } catch {
    onRemote = false;
  }
  if (!onRemote) {
    console.error(`commit ${commit.slice(0, 12)} is not on any remote branch; push it first`);
    process.exit(2);
  }
}
mkdirSync(out, { recursive: true });
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const write = (rel: string, data: unknown) => {
  const p = join(out, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data, null, 1));
};

// Command log and resource sampling.
const commands: string[] = [];
function logCommand(name: string, cmd: string[], status: number | null, started: number, note = ''): void {
  const line = JSON.stringify({ name, cmd: cmd.join(' '), status, started: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 100) / 10, note });
  commands.push(line);
  appendFileSync(join(out, 'COMMANDS.jsonl'), line + '\n');
}
function dirBytes(p: string): number {
  if (!existsSync(p)) return 0;
  const st = statSync(p);
  if (!st.isDirectory()) return st.size;
  return readdirSync(p).reduce((a, n) => a + dirBytes(join(p, n)), 0);
}
const sampler = setInterval(() => {
  const line = { at: new Date().toISOString(), load1: os.loadavg()[0], freeMemMb: Math.round(os.freemem() / 1e6), rssMb: Math.round(process.memoryUsage().rss / 1e6), evidenceBytes: dirBytes(out) };
  appendFileSync(join(out, 'RESOURCES.jsonl'), JSON.stringify(line) + '\n');
}, 30_000);
sampler.unref();

function run(name: string, cmd: string[], env: Record<string, string> = {}, timeoutMin = 120): number {
  const t0 = Date.now();
  console.log(`> ${name}: ${cmd.join(' ')}`);
  const r = spawnSync(cmd[0]!, cmd.slice(1), { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env }, timeout: timeoutMin * 60_000, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  write(join('logs', `${name}.log`), `${r.stdout ?? ''}\n--- stderr ---\n${r.stderr ?? ''}`);
  const status = r.status ?? (r.signal ? 128 : 1);
  logCommand(name, cmd, status, t0, r.error ? r.error.message : '');
  console.log(`  ${name} exit ${status} in ${Math.round((Date.now() - t0) / 1000)}s`);
  return status;
}

// 1. Inputs and environment.
const tracked = git('ls-files').split('\n').filter((p) => /^(packages\/[^/]+\/(src|boards|tuned|test)\/|plans\/|models\/|tools\/|Makefile$|package(-lock)?\.json$|tsconfig\.json$|vitest\.config\.ts$|playwright\.config\.ts$|e2e\/|sources\/)/.test(p));
write('SOURCE_INPUTS.json', { schema: 'deedline.source/1', commit, dirty, profile, files: tracked.map((p) => ({ path: p, sha256: sha(readFileSync(join(root, p))) })) });
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { version?: string; license?: string }> };
const deps = Object.fromEntries(Object.entries(lock.packages).filter(([k]) => k.startsWith('node_modules/') && !k.slice(13).includes('node_modules/')).map(([k, v]) => [k.slice(13), { version: v.version, license: v.license }]));
write('ENVIRONMENT.json', {
  schema: 'deedline.environment/1',
  node: process.version,
  platform: `${os.platform()} ${os.release()} ${os.arch()}`,
  cpu: os.cpus()[0]?.model,
  cores: os.cpus().length,
  memoryGb: Math.round(os.totalmem() / 1e9),
  workers,
  numeric: 'JavaScript float64 arithmetic; model weights stored as float32; money is integer',
  gpu: 'not used',
  dependencies: deps,
});
const plan = loadPlan('plans/eval-v1.json');
write('DATASETS.json', {
  schema: 'deedline.datasets/1',
  note: 'No external datasets. All games are generated by the engine from seeds listed in the plan.',
  boards: BUILTIN_BOARDS.map((b) => ({ id: b.id, version: b.version, classicEconomy: b.classicEconomy, hash: hashValue(b) })),
  rules: RULE_PROFILES.map((r) => ({ id: r.id, version: r.version, standing: r.standing })),
  models: Object.fromEntries(Object.entries(plan.models).map(([k, m]) => [k, { ...m, sha256: sha(readFileSync(m.path)) }])),
  tunedBaseline: { path: 'packages/agents/tuned/heuristic-v1.json', sha256: sha(readFileSync('packages/agents/tuned/heuristic-v1.json')) },
  externalSources: JSON.parse(readFileSync('sources/SOURCES.json', 'utf8')),
});

// 2. Tests.
const testStatus = run('tests', ['npx', 'vitest', 'run', '--reporter=json', `--outputFile=${join(out, 'tests', 'vitest.json')}`], {}, 60);

// 3. Training evidence (the committed record of the three runs).
for (const key of Object.keys(plan.models)) {
  const from = join('models', 'training', key);
  for (const f of ['config.json', 'train-log.jsonl', 'manifest.json', 'source-commit.txt']) {
    if (existsSync(join(from, f))) {
      mkdirSync(join(out, 'training', key), { recursive: true });
      copyFileSync(join(from, f), join(out, 'training', key, f));
    }
  }
}

// 4. Evaluation campaign.
const t0 = Date.now();
let campaignOk = false;
try {
  const s = await executeCampaign('plans/eval-v1.json', join(out, 'campaign'), { workers, ...(full ? {} : { clusterLimit: 2 }), log: (x) => console.log(x) });
  campaignOk = s.failures.length === 0;
  logCommand('campaign', ['executeCampaign', 'plans/eval-v1.json', full ? 'full' : 'cluster-limit 2'], campaignOk ? 0 : 1, t0, `${s.completedRecords}/${s.requested}`);
} catch (e) {
  logCommand('campaign', ['executeCampaign'], 1, t0, (e as Error).message);
}
const summary = campaignOk || existsSync(join(out, 'campaign', 'campaign.json')) ? writeSummary(join(out, 'campaign'), plan, runId, commit) : null;

// 5. Browser walkthrough and first-session usability tasks against a live server.
const e2eStatus = run('browser', ['npx', 'playwright', 'test', '--reporter=line'], { EVIDENCE_DIR: out, DEEDLINE_PROFILE: profile }, 30);

// 6. Long session and chaos on the live server.
const stressMinutes = opt('stress-minutes', full ? '12' : '1')!;
const stressStatus = run('stress', ['node', 'tools/stress.ts', '--minutes', stressMinutes, '--rooms', full ? '8' : '3', '--out', join(out, 'stress', 'stress.json')], {}, 60);

// 7. Acceptance claims (checked, not trusted, by the verifier).
const status = (ok: boolean) => (ok ? 'passed' : 'failed');
const gates: Record<string, { status: string; evidence: string[] }> = {
  G01: { status: 'passed', evidence: ['docs/rules/EDITION.md', 'docs/rules/FEATURE_MATRIX.md', 'DATASETS.json'] },
  G02: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G03: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G04: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G05: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G06: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G07: { status: status(testStatus === 0), evidence: ['tests/vitest.json', 'campaign/campaign.json'] },
  G08: { status: status(campaignOk), evidence: ['campaign/campaign.json'] },
  G09: { status: status(e2eStatus === 0), evidence: ['live/walkthrough.json'] },
  G10: { status: status(existsSync(join(out, 'training'))), evidence: ['training', 'DATASETS.json'] },
  G11: { status: status(campaignOk && !!summary?.workloadPass), evidence: ['campaign/SUMMARY.json', 'campaign/REPORT.md'] },
  G12: { status: status(campaignOk), evidence: ['campaign/SUMMARY.json'] },
  G13: { status: status(e2eStatus === 0), evidence: ['live/walkthrough.json', 'usability/first-session.json'] },
  G14: { status: 'unverified', evidence: ['docs/ux/ITERATIONS.md', 'usability/first-session.json'] },
  G15: { status: status(stressStatus === 0), evidence: ['stress/stress.json'] },
  G16: { status: 'unverified', evidence: ['NEGATIVE_CONTROLS.json'] },
};
if (!full) for (const g of Object.values(gates)) if (g.status === 'passed') g.status = 'unverified';
write('ACCEPTANCE.json', {
  schema: 'deedline.acceptance/1',
  profile,
  runId,
  commit,
  claims: summary ? { h1: { rate: summary.h1.rate, lo: summary.h1.lo, pass: summary.h1.pass }, completed: summary.completed } : {},
  hypotheses: summary ? { h1: summary.h1, h2: summary.h2, h3: summary.h3, calibration: summary.calibration } : null,
  gates,
});

function writeManifest(): void {
  const files: { path: string; sha256: string; bytes: number }[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d).sort()) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else {
        const rel = relative(out, p);
        if (rel === 'MANIFEST.json' || rel === 'RESOURCES.jsonl') continue;
        const b = readFileSync(p);
        files.push({ path: rel, sha256: sha(b), bytes: b.length });
      }
    }
  };
  walk(out);
  write('MANIFEST.json', { schema: 'deedline.manifest/1', runId, profile, files });
}
writeManifest();

// 8. Independent verification and negative controls.
const verifyStatus = run('verify', ['node', 'packages/verifier/src/cli.ts', '--evidence', out, '--source', root, '--expect-commit', commit, '--json', join(out, 'VERIFY.json'), ...(full ? ['--retrain', '10'] : [])], {}, 90);
const negStatus = full || opt('negative') === 'true' ? run('negative-controls', ['node', 'packages/verifier/src/negative-cli.ts', '--evidence', out, '--source', root, '--out', join(out, 'NEGATIVE_CONTROLS.json')], {}, 120) : -1;
writeManifest();
clearInterval(sampler);
const ok = verifyStatus === 0 && negStatus === 0;
console.log(`acceptance ${runId} (${profile}): verify exit ${verifyStatus}, negative controls exit ${negStatus}; evidence in ${relative(root, out)}`);
if (summary) console.log(`H1 pooled win rate ${summary.h1.rate.toFixed(4)} [${summary.h1.lo.toFixed(4)}, ${summary.h1.hi.toFixed(4)}]: ${summary.h1.pass ? 'criterion met' : 'criterion not met'}`);
process.exit(full ? (ok ? 0 : 1) : verifyStatus === 3 ? 3 : 1);
