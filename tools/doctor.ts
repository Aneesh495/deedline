// Environment report. Prints what this machine can run and exits nonzero if
// a required piece is missing. Nothing here installs or changes anything.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statfsSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';

interface Item {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
}

const items: Item[] = [];
const add = (name: string, ok: boolean, required: boolean, detail: string) => items.push({ name, ok, required, detail });
const tryRun = (cmd: string, args: string[]): string | null => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
};

const [major] = process.versions.node.split('.').map(Number);
add('node', major! >= 24, true, `${process.version} (24 or newer runs TypeScript sources directly)`);
add('cpu', true, true, `${os.cpus()[0]?.model ?? 'unknown'}, ${os.cpus().length} logical cores, ${os.arch()}`);
add('memory', os.totalmem() >= 4e9, true, `${(os.totalmem() / 1e9).toFixed(1)} GB total, ${(os.freemem() / 1e9).toFixed(1)} GB free`);
add('gpu', true, false, 'not used: training and inference run on the CPU in float64 arithmetic with float32 weights');
add('numeric', Math.fround(0.1) !== 0.1 && Number.isSafeInteger(2 ** 53 - 1), true, 'IEEE 754 float64, float32 rounding available, safe integers to 2^53');
try {
  const fs = statfsSync('.');
  const free = (fs.bavail * fs.bsize) / 1e9;
  add('disk', free > 5, true, `${free.toFixed(1)} GB free on the project volume (campaigns need about 1 GB)`);
} catch {
  add('disk', false, true, 'could not read free space');
}
const projectRequire = createRequire(join(process.cwd(), 'package.json'));
const missingDependencies = ['vitest', 'react'].filter((name) => {
  try {
    const packageRoot = realpathSync(join('node_modules', name));
    const entry = realpathSync(projectRequire.resolve(name));
    const fromPackage = relative(packageRoot, entry);
    return fromPackage === '..' || fromPackage.startsWith(`..${sep}`) || isAbsolute(fromPackage);
  } catch {
    return true;
  }
});
add('npm dependencies', missingDependencies.length === 0, true, missingDependencies.length
  ? `cannot resolve ${missingDependencies.join(', ')}; run make bootstrap`
  : 'installed');
// dot prints its version on stderr, so ask a shell to merge the streams.
const dot = tryRun('sh', ['-c', 'dot -V 2>&1']) || null;
add('graphviz', dot !== null, false, dot ?? 'not found: needed only by make docs to render diagrams');
const cache = join(os.homedir(), os.platform() === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright');
const browsers = existsSync(cache) ? readdirSync(cache).filter((d) => d.startsWith('chromium')) : [];
const pw = existsSync('node_modules/@playwright/test/package.json') ? (JSON.parse(readFileSync('node_modules/@playwright/test/package.json', 'utf8')) as { version: string }).version : null;
add('browser for e2e', browsers.length > 0, false, browsers.length ? `${browsers.join(', ')} with @playwright/test ${pw}` : 'run make bootstrap (needed by browser tests and acceptance)');
for (const r of ['A', 'B', 'C']) {
  const p = `models/L-${r}.model.json`;
  add(`model L-${r}`, existsSync(p), true, existsSync(p) ? `${(readFileSync(p).length / 1024).toFixed(0)} KiB` : 'missing');
}
add('client build', existsSync('packages/client/dist/index.html'), false, existsSync('packages/client/dist/index.html') ? 'built' : 'run make build');
const head = tryRun('git', ['rev-parse', '--short', 'HEAD']);
const dirty = tryRun('git', ['status', '--porcelain', '--untracked-files=no']);
add('git', head !== null, false, head ? `HEAD ${head}${dirty ? ', working tree has changes (full acceptance needs a clean tree)' : ', clean'}` : 'not a git checkout');
try {
  execFileSync(process.execPath, ['-e', "new (require('node:worker_threads').Worker)('process.exit(0)', { eval: true })"], { stdio: 'ignore' });
  add('worker threads', true, true, 'available (arena and training use a bounded pool)');
} catch {
  add('worker threads', false, true, 'unavailable');
}
add('profiles', true, true, 'diag: small CPU run, never counts as acceptance; full: experiment plan v1 (about 1-2 hours on 8 cores)');

let bad = 0;
for (const i of items) {
  const mark = i.ok ? 'ok  ' : i.required ? 'FAIL' : 'warn';
  if (!i.ok && i.required) bad++;
  console.log(`${mark} ${i.name.padEnd(17)} ${i.detail}`);
}
process.exit(bad ? 1 : 0);
