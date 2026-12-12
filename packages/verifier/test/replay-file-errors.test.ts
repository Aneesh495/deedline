import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Replaying a missing or malformed file used to print a Node stack trace.
function replay(file: string) {
  return spawnSync(process.execPath, ['tools/replay.ts', '--file', file], { encoding: 'utf8' });
}

describe('replay file errors', () => {
  it('reports a missing file on one line', () => {
    const r = replay('/nonexistent/replay.json');
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe('cannot read replay file /nonexistent/replay.json: no such file');
    expect(r.stderr).not.toContain('    at ');
  });

  it('reports invalid JSON on one line', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'deedline-replay-')), 'bad.json');
    writeFileSync(file, '{bad');
    const r = replay(file);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('is not valid JSON');
    expect(r.stderr).not.toContain('    at ');
  });
});
