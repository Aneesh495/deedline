// Verifier entry point.
//   node packages/verifier/src/cli.ts --evidence evidence/RUN [--source .] [--expect-commit SHA] [--rerun 1] [--json out.json]
// Exit status: 0 verified full acceptance, 1 verification failed,
// 3 diagnostic bundle, 4 sound full bundle with incomplete gates, 2 usage error.

import { writeFileSync } from 'node:fs';
import { verify } from './verify.ts';

function args(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) out[a.slice(2)] = argv[i + 1] && !argv[i + 1]!.startsWith('--') ? argv[++i]! : 'true';
  }
  return out;
}

const a = args(process.argv.slice(2));
if (!a.evidence) {
  console.error('usage: cli.ts --evidence <dir> [--source <checkout>] [--expect-commit <sha>] [--rerun <n>] [--json <file>]');
  process.exit(2);
}
const quiet = a.quiet === 'true';
const report = await verify({
  evidence: a.evidence,
  source: a.source ?? process.cwd(),
  ...(a['expect-commit'] ? { expectCommit: a['expect-commit'] } : {}),
  rerunPerMatchup: Number(a.rerun ?? 1),
  inner: a.inner === 'true',
  log: quiet ? () => { } : (s) => console.log(s),
});
if (a.json) writeFileSync(a.json, JSON.stringify(report, null, 1));
const failed = report.checks.filter((c) => !c.ok);
console.log(`verdict: ${report.verdict} (${report.checks.length - failed.length}/${report.checks.length} checks passed, profile ${report.profile})`);
for (const c of failed) console.log(`  failed ${c.name}: ${c.detail}`);
if (report.verdict === 'incomplete') {
  for (const reason of report.recomputed.incomplete as string[]) console.log(`  incomplete ${reason}`);
}
process.exit(report.verdict === 'pass' ? 0 : report.verdict === 'diagnostic' ? 3 : report.verdict === 'incomplete' ? 4 : 1);
