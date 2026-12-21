import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('doctor dependencies', () => {
  it('does not report an interrupted installation as usable', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'deedline-doctor-'));
    try {
      mkdirSync(join(cwd, 'node_modules', 'vitest'), { recursive: true });
      mkdirSync(join(cwd, 'node_modules', 'react'), { recursive: true });
      const result = spawnSync(process.execPath, [resolve('tools/doctor.ts')], { cwd, encoding: 'utf8' });
      expect(result.stdout).toMatch(/^FAIL npm dependencies\s+cannot resolve vitest, react/m);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
