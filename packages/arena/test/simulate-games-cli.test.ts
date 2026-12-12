import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

// simulate --games 0, -1, abc or 2.5 used to run nothing (or a partial count) and exit 0.
function simulate(...extra: string[]) {
  return spawnSync(process.execPath, ['packages/arena/src/cli.ts', 'simulate', '--lineup', 'random,random', ...extra], { encoding: 'utf8' });
}

describe('simulate --games validation', () => {
  for (const bad of ['0', '-1', 'abc', '2.5']) {
    it('rejects --games ' + bad, () => {
      const r = simulate('--games', bad);
      expect(r.status).toBe(2);
      expect(r.stderr).toContain('positive whole number');
      expect(r.stdout).not.toContain('simulated');
    });
  }

  it('still simulates a positive whole number of games', () => {
    const r = simulate('--games', '2');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('simulated 2 games');
  });
});
