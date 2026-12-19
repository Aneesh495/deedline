import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// audit-headless printed a Node stack trace for missing arguments, --help,
// missing directories, and directories that are not campaigns.
function audit(...args: string[]) {
  return spawnSync(process.execPath, ['tools/audit-headless.ts', ...args], { encoding: 'utf8' });
}

const usage = 'usage: audit-headless.ts <campaign-directory> [...]';

describe('audit-headless errors', () => {
  it('prints usage on one line when no directory is given', () => {
    const r = audit();
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe(usage);
  });

  it('prints usage and exits 0 for --help and -h', () => {
    for (const flag of ['--help', '-h']) {
      const r = audit(flag);
      expect(r.status).toBe(0);
      expect(r.stdout.trim()).toBe(usage);
      expect(r.stderr).toBe('');
    }
  });

  it('reports a missing campaign directory on one line', () => {
    const r = audit('no-such-campaign');
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe('campaign directory no-such-campaign does not exist');
  });

  it('reports a directory that is not a campaign without a stack trace', () => {
    const dir = mkdtempSync(join(tmpdir(), 'deedline-audit-'));
    const r = audit(dir);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split('\n')).toHaveLength(1);
    expect(r.stderr).not.toContain('    at ');
  });
});
