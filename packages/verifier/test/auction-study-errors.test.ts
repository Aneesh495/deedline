import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// auction-study printed a Node stack trace for missing arguments, --help,
// an existing output directory, and a report-only directory with no study.
function study(...args: string[]) {
  return spawnSync(process.execPath, ['tools/auction-study.ts', ...args], { encoding: 'utf8' });
}

const usage = 'usage: auction-study.ts --out <dir> [--report-only]';

describe('auction-study errors', () => {
  it('prints usage on one line when --out is missing', () => {
    for (const args of [[], ['--out']]) {
      const r = study(...args);
      expect(r.status).toBe(1);
      expect(r.stderr.trim()).toBe(usage);
    }
  });

  it('prints usage and exits 0 for --help and -h', () => {
    for (const flag of ['--help', '-h']) {
      const r = study(flag);
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe(usage);
      expect(r.stderr).toBe('');
    }
  });

  it('reports an existing output directory on one line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deedline-auction-'));
    const r = study('--out', dir);
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe('choose a fresh output directory');
  });

  it('reports a report-only directory without a study and without a stack trace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deedline-auction-'));
    const r = study('--out', join(dir, 'missing'), '--report-only');
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).toContain('source-commit.txt');
    expect(r.stderr).not.toContain('    at ');
  });
});
