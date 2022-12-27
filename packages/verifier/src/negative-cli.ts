// Run the semantic negative controls against a verified bundle.
//   node packages/verifier/src/negative-cli.ts --evidence evidence/RUN [--source .] [--out file] [--only a,b]
// Exit status 0 only if every control was rejected for its expected reason.

import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runControls } from './negative.ts';

const argv = process.argv.slice(2);
const get = (k: string) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const evidence = get('evidence');
if (!evidence) {
  console.error('usage: negative-cli.ts --evidence <dir> [--source <checkout>] [--out <file>] [--only names]');
  process.exit(2);
}
const results = runControls({
  evidence,
  source: get('source') ?? process.cwd(),
  verifierCli: fileURLToPath(new URL('./cli.ts', import.meta.url)),
  ...(get('only') ? { only: get('only')!.split(',') } : {}),
  log: (s) => console.log(s),
});
const out = { schema: 'deedline.negative/1', at: new Date().toISOString(), controls: results, allRejected: results.length > 0 && results.every((r) => r.passed) };
const path = get('out');
if (path) writeFileSync(path, JSON.stringify(out, null, 1));
console.log(`${results.filter((r) => r.passed).length}/${results.length} negative controls rejected for the expected reason`);
process.exit(out.allRejected ? 0 : 1);
