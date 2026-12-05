// Acceptance campaign: produces a complete evidence bundle for one source
// commit, then verifies it with the separate verifier and runs the semantic
// negative controls. Writes nothing outside evidence/<RUN_ID>/.
//
//   node tools/acceptance.ts --run-id R1 --profile full|diag [--workers 7] [--stress-minutes 12]
//
// The full profile refuses to run from a dirty tree, from a commit that is
// not on the remote, or into an existing evidence directory. The diag
// profile runs a reduced plan and its bundle can never verify as accepted.

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import { join, relative, resolve } from 'node:path';
import { executeCampaign, loadPlan, writeSummary } from '../packages/arena/src/index.ts';
import { BUILTIN_BOARDS, RULE_PROFILES, hashValue } from '../packages/engine/src/index.ts';
import { sourcePaths } from '../packages/verifier/src/verify.ts';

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
function logCommand(name: string, cmd: string[], status: number | null, started: number, note = ''): void {
  const line = JSON.stringify({ name, cmd: cmd.join(' '), status, started: new Date(started).toISOString(), seconds: Math.round((Date.now() - started) / 100) / 10, note });
  appendFileSync(join(out, 'COMMANDS.jsonl'), line + '\n');
}
function dirBytes(p: string): number {
  if (!existsSync(p)) return 0;
  const st = statSync(p);
  if (!st.isDirectory()) return st.size;
  return readdirSync(p).reduce((a, n) => a + dirBytes(join(p, n)), 0);
}
mkdirSync('runs', { recursive: true });
const scratch = mkdtempSync(resolve('runs', 'acceptance-'));
process.on('exit', () => rmSync(scratch, { recursive: true, force: true }));

function sample(): void {
  const fs = statfsSync(out);
  const line = { at: new Date().toISOString(), load1: os.loadavg()[0], freeMemMb: Math.round(os.freemem() / 1e6), rssMb: Math.round(process.memoryUsage().rss / 1e6), evidenceBytes: dirBytes(out), scratchBytes: dirBytes(scratch), diskAvailableBytes: fs.bavail * fs.bsize };
  appendFileSync(join(out, 'RESOURCES.jsonl'), JSON.stringify(line) + '\n');
}
sample();
const sampler = setInterval(sample, 30_000);
sampler.unref();

async function run(name: string, cmd: string[], env: Record<string, string> = {}, timeoutMin = 120): Promise<number> {
  const t0 = Date.now();
  console.log(`> ${name}: ${cmd.join(' ')}`);
  mkdirSync(join(out, 'logs'), { recursive: true });
  // The verifier sees the exact manifest while it runs. Publish its own
  // output only after the process closes its log.
  const runningLog = join(scratch, `${name}.log`);
  const fd = openSync(runningLog, 'w');
  let note = '';
  let status: number;
  try {
    const child = spawn(cmd[0]!, cmd.slice(1), {
      cwd: root, stdio: ['ignore', fd, fd], detached: process.platform !== 'win32',
      env: { ...process.env, TMPDIR: scratch, ...env },
    });
    const timer = setTimeout(() => {
      note = `timed out after ${timeoutMin} minutes`;
      if (child.pid && process.platform !== 'win32') {
        try { process.kill(-child.pid, 'SIGKILL'); } catch { /* child already exited */ }
      } else child.kill('SIGKILL');
    }, timeoutMin * 60_000);
    status = await new Promise<number>((resolve) => {
      child.once('error', (error) => { note = error.message; });
      child.once('close', (code, signal) => resolve(code ?? (signal ? 128 : 1)));
    });
    clearTimeout(timer);
  } finally {
    closeSync(fd);
    renameSync(runningLog, join(out, 'logs', `${name}.log`));
  }
  logCommand(name, cmd, status, t0, note);
  console.log(`  ${name} exit ${status} in ${Math.round((Date.now() - t0) / 1000)}s`);
  return status;
}

// 1. Inputs and environment.
const tracked = sourcePaths(root);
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
const dataStatus = await run('data', ['make', 'data'], {}, 5);
const testStatus = await run('tests', ['npx', 'vitest', 'run', '--reporter=json', `--outputFile=${join(out, 'tests', 'vitest.json')}`], {}, 60);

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

// 4–6. Start the independent live work while the arena runs.
const browser = run('browser', ['npx', 'playwright', 'test', '--reporter=line'], { EVIDENCE_DIR: out, DEEDLINE_PROFILE: profile }, 30);
const stressMinutes = opt('stress-minutes', full ? '12' : '1')!;
const stress = run('stress', ['node', 'tools/stress.ts', '--minutes', stressMinutes, '--rooms', full ? '8' : '3', '--drain-seconds', full ? '1200' : '120', '--out', join(out, 'stress', 'stress.json')], {}, 60);

const t0 = Date.now();
let campaignOk = false;
try {
  const s = await executeCampaign('plans/eval-v1.json', join(out, 'campaign'), { workers, ...(full ? {} : { clusterLimit: 2 }), log: (x) => console.log(x) });
  campaignOk = s.failures.length === 0;
  logCommand('campaign', ['executeCampaign', 'plans/eval-v1.json', full ? 'full' : 'cluster-limit 2'], campaignOk ? 0 : 1, t0, `${s.completedRecords}/${s.requested}`);
} catch (e) {
  logCommand('campaign', ['executeCampaign'], 1, t0, (e as Error).message);
}
const summary = existsSync(join(out, 'campaign', 'campaign.json')) ? writeSummary(join(out, 'campaign'), plan, runId, commit) : null;
const [e2eStatus, stressStatus] = await Promise.all([browser, stress]);

// 7. Acceptance claims (checked, not trusted, by the verifier).
const status = (ok: boolean) => (ok ? 'passed' : 'failed');
const gates: Record<string, { status: string; evidence: string[]; note?: string }> = {
  G01: { status: status(dataStatus === 0), evidence: ['docs/rules/EDITION.md', 'docs/rules/FEATURE_MATRIX.md', 'DATASETS.json', 'logs/data.log'] },
  G02: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G03: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G04: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G05: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G06: { status: status(testStatus === 0), evidence: ['tests/vitest.json'] },
  G07: { status: status(testStatus === 0), evidence: ['tests/vitest.json', 'campaign/campaign.json'] },
  G08: { status: status(campaignOk && !!summary?.completed), evidence: ['campaign/campaign.json'] },
  G09: { status: status(e2eStatus === 0), evidence: ['live/walkthrough.json'] },
  G10: { status: status(existsSync(join(out, 'training'))), evidence: ['training', 'DATASETS.json'] },
  G11: { status: status(campaignOk && !!summary?.workloadPass && !!summary.h1.pass && !!summary.calibration?.pass), evidence: ['campaign/SUMMARY.json', 'campaign/REPORT.md'] },
  G12: { status: status(campaignOk), evidence: ['campaign/SUMMARY.json'] },
  G13: { status: status(e2eStatus === 0), evidence: ['live/walkthrough.json', 'usability/first-session.json'] },
  // Scripted sessions are measured here; sessions with real consenting
  // players were not available, so the gate cannot be claimed.
  G14: { status: 'blocked', evidence: ['docs/ux/ITERATIONS.md', 'usability/first-session.json'], note: 'no real playtesters; scripted first-session measurements only' },
  G15: { status: status(stressStatus === 0), evidence: ['stress/stress.json'] },
  G16: { status: 'unverified', evidence: ['NEGATIVE_CONTROLS.json', 'VERIFY.json'] },
};
if (!full) for (const g of Object.values(gates)) if (g.status === 'passed') g.status = 'unverified';
function writeAcceptance(): void {
  write('ACCEPTANCE.json', {
    schema: 'deedline.acceptance/1',
    profile,
    runId,
    commit,
    claims: summary ? { h1: { rate: summary.h1.rate, lo: summary.h1.lo, pass: summary.h1.pass }, completed: summary.completed } : {},
    hypotheses: summary ? { h1: summary.h1, h2: summary.h2, h3: summary.h3, calibration: summary.calibration } : null,
    gates,
  });
}
writeAcceptance();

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

// 8. Negative controls first (each tampers with a copy of the bundle as it
// stands now, after the untouched copy verifies), then the independent
// verification of the whole bundle, which also checks the controls' report.
const negStatus = full || opt('negative') === 'true' ? await run('negative-controls', ['node', 'packages/verifier/src/negative-cli.ts', '--evidence', out, '--source', root, '--out', join(out, 'NEGATIVE_CONTROLS.json')], {}, 240) : -1;
if (full && negStatus === 0) gates.G16!.status = 'passed';
writeAcceptance();
writeManifest();
const verifyStatus = await run('verify', ['node', 'packages/verifier/src/cli.ts', '--evidence', out, '--source', root, '--expect-commit', commit, '--json', join(out, 'VERIFY.json')], {}, 90);
clearInterval(sampler);
sample();
writeManifest();
const ok = verifyStatus === 0 && negStatus === 0;
console.log(`acceptance ${runId} (${profile}): verify exit ${verifyStatus}, negative controls exit ${negStatus}; evidence in ${relative(root, out)}`);
if (summary) console.log(`H1 pooled win rate ${summary.h1.rate.toFixed(4)} [${summary.h1.lo.toFixed(4)}, ${summary.h1.hi.toFixed(4)}]: ${summary.h1.pass ? 'criterion met' : 'criterion not met'}`);
if (full) process.exit(ok ? 0 : verifyStatus === 4 && negStatus === 0 ? 4 : 1);
const controlsOk = negStatus === -1 || negStatus === 0;
const commandsOk = dataStatus === 0 && testStatus === 0 && e2eStatus === 0 && stressStatus === 0 && campaignOk;
process.exit(verifyStatus === 3 && controlsOk && commandsOk ? 3 : 1);
