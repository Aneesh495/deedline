import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// A bad option value used to print the error plus a Node stack trace.
function cli(...args: string[]) {
  return spawnSync(process.execPath, ['packages/arena/src/cli.ts', ...args], { encoding: 'utf8' });
}

describe('arena CLI error reporting', () => {
  it('reports an unknown lineup seat on one line', () => {
    const r = cli('simulate', '--games', '2', '--lineup', 'nope');
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe('error: simulate supports random, heuristic and search seats, got nope');
    expect(r.stderr).not.toContain('    at ');
  });

  it('reports an unknown training profile on one line', () => {
    const r = cli('train', '--profile', 'bogus');
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe('error: profile must be diag or full');
    expect(r.stderr).not.toContain('    at ');
  });
});
