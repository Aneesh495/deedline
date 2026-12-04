// Semantic negative controls. Each control copies a verified bundle, makes
// one meaningful change, recomputes every ordinary hash so the bundle is
// structurally valid again, runs the real verifier as a subprocess and
// records its exit status and the checks it failed. A control passes only
// if the verifier rejects the tampered bundle for the expected reason.

import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { sha256 } from './bundle.ts';
import type { PlanFile, RawRow } from './recompute.ts';
import { selectProbes } from './recompute.ts';

export interface ControlResult {
  name: string;
  description: string;
  expectCheck: string;
  exitStatus: number | null;
  rejected: boolean;
  failedChecks: string[];
  reasons: string[];
  passed: boolean;
  seconds: number;
}

interface Ctx {
  dir: string;
  src: string;
  plan: PlanFile;
}

function listFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else out.push(relative(root, p));
    }
  };
  walk(root);
  return out.sort();
}

/** Rewrite MANIFEST.json so every file's hash and size are correct again. */
export function rehash(dir: string): void {
  const man = JSON.parse(readFileSync(join(dir, 'MANIFEST.json'), 'utf8')) as { files: { path: string; sha256: string; bytes: number }[] };
  const present = new Set(listFiles(dir));
  // Deleted files drop out of the manifest; every remaining entry is rehashed.
  man.files = man.files
    .filter((f) => present.has(f.path))
    .map((f) => {
      const b = readFileSync(join(dir, f.path));
      return { path: f.path, sha256: sha256(b), bytes: b.length };
    });
  writeFileSync(join(dir, 'MANIFEST.json'), JSON.stringify(man, null, 1));
}

function campaign(dir: string): { files: { matchup: string; path: string; games: number; sha256: string; bytes: number }[]; models: Record<string, { id: string }> } & Record<string, unknown> {
  return JSON.parse(readFileSync(join(dir, 'campaign', 'campaign.json'), 'utf8'));
}

/** Edit one game row in its gzip file and keep campaign.json consistent. */
function editRow(dir: string, gameId: string, fn: (row: RawRow) => void): void {
  const c = campaign(dir);
  for (const f of c.files) {
    const p = join(dir, 'campaign', f.path);
    const lines = gunzipSync(readFileSync(p)).toString('utf8').split('\n').filter(Boolean);
    const i = lines.findIndex((l) => (JSON.parse(l) as RawRow).record.gameId === gameId);
    if (i < 0) continue;
    const row = JSON.parse(lines[i]!) as RawRow;
    fn(row);
    lines[i] = JSON.stringify(row);
    const gz = gzipSync(Buffer.from(lines.join('\n') + '\n'));
    writeFileSync(p, gz);
    f.sha256 = sha256(gz);
    f.bytes = gz.length;
    writeFileSync(join(dir, 'campaign', 'campaign.json'), JSON.stringify(c, null, 2));
    return;
  }
  throw new Error(`game ${gameId} not found`);
}

/** A finished game the verifier will replay, chosen with the verifier's own probe rule. */
function finishedProbe(c: Ctx): string {
  const status = new Map<string, string>();
  for (const f of campaign(c.dir).files) {
    for (const l of gunzipSync(readFileSync(join(c.dir, 'campaign', f.path))).toString('utf8').split('\n').filter(Boolean)) {
      const r = (JSON.parse(l) as RawRow).record;
      status.set(r.gameId, r.status);
    }
  }
  const rule = (c.plan as PlanFile & { probes?: { modulus: number; perMatchup: number } }).probes ?? { modulus: 61, perMatchup: 2 };
  const probes = selectProbes([...status.keys()], c.plan.id, rule.modulus, rule.perMatchup, sha256);
  const id = probes.find((g) => status.get(g) === 'finished');
  if (!id) throw new Error('no finished probe game');
  return id;
}

interface Control {
  name: string;
  description: string;
  expectCheck: string;
  extraArgs?: (c: Ctx) => string[];
  apply: (c: Ctx) => void;
  rehash?: boolean;
}

function walk(c: Ctx, fn: (w: Record<string, unknown> & { entries: unknown[]; claims: Record<string, number>; messages: { obs: Record<string, unknown> }[]; reveal: { seed: string } }) => void): void {
  const p = join(c.dir, 'live', 'walkthrough.json');
  const w = JSON.parse(readFileSync(p, 'utf8'));
  fn(w);
  writeFileSync(p, JSON.stringify(w));
}

export const CONTROLS: Control[] = [
  {
    name: 'forged-dice',
    description: 'Replace the revealed seed of the live room trace, as if different dice had been rolled.',
    expectCheck: 'walkthrough',
    apply: (c) => walk(c, (w) => (w.reveal.seed = sha256(`forged:${w.reveal.seed}`).slice(0, 32))),
  },
  {
    name: 'double-asset',
    description: 'Duplicate the accepted trade command in the live room journal so one deed would change hands twice.',
    expectCheck: 'walkthrough',
    apply: (c) =>
      walk(c, (w) => {
        const entries = w.entries as { n: number; a: { t: string; accept?: boolean } }[];
        const i = entries.findIndex((e) => e.a.t === 'respond' && e.a.accept === true);
        if (i < 0) throw new Error('no accepted trade in walkthrough');
        entries.splice(i + 1, 0, { ...entries[i]!, n: entries[i]!.n + 1 });
      }),
  },
  {
    name: 'wrong-bank-stock',
    description: 'Claim one more house in the bank at the end of the live game than the replay produces.',
    expectCheck: 'walkthrough',
    apply: (c) => walk(c, (w) => (w.claims.bankHouses = (w.claims.bankHouses ?? 0) + 1)),
  },
  {
    name: 'secret-deck-exposure',
    description: 'Insert the hidden deck order into one captured client message.',
    expectCheck: 'walkthrough',
    apply: (c) =>
      walk(c, (w) => {
        const m = w.messages[Math.floor(w.messages.length / 2)]!;
        const decks = m.obs.decks as Record<string, Record<string, unknown>>;
        decks.fortune!.queue = ['F01', 'F02', 'F03'];
      }),
  },
  {
    name: 'wrong-model-id',
    description: 'Record a different model id for the first learned model in the campaign.',
    expectCheck: 'model-identity',
    apply: (c) => {
      const camp = campaign(c.dir);
      const k = Object.keys(camp.models)[0]!;
      camp.models[k]!.id = sha256(`other-model:${k}`);
      writeFileSync(join(c.dir, 'campaign', 'campaign.json'), JSON.stringify(camp, null, 2));
    },
  },
  {
    name: 'forged-outcome',
    description: 'Swap the winner of a replay-probe game with another seat, keeping ranks, eliminations and cash structurally consistent.',
    expectCheck: 'replay-probes',
    apply: (c) => {
      const id = finishedProbe(c);
      editRow(c.dir, id, (r) => {
        const g = r.record;
        const loser = g.eliminated[g.eliminated.length - 1]!;
        const winner = g.winner!;
        g.eliminated[g.eliminated.length - 1] = winner;
        g.winner = loser;
        [g.ranks[winner], g.ranks[loser]] = [g.ranks[loser]!, g.ranks[winner]!];
        [g.finalCash[winner], g.finalCash[loser]] = [g.finalCash[loser]!, g.finalCash[winner]!];
      });
    },
  },
  {
    name: 'truncated-replay',
    description: 'Drop the last recorded command of a replay-probe game.',
    expectCheck: 'replay-probes',
    apply: (c) => editRow(c.dir, finishedProbe(c), (r) => r.record.actions!.pop()),
  },
  {
    name: 'inflated-claim',
    description: 'Raise the claimed primary win rate and flip its pass flag.',
    expectCheck: 'endpoints',
    apply: (c) => {
      const p = join(c.dir, 'ACCEPTANCE.json');
      const a = JSON.parse(readFileSync(p, 'utf8'));
      a.claims.h1.rate += 0.05;
      a.claims.h1.lo += 0.05;
      a.claims.h1.pass = !a.claims.h1.pass;
      writeFileSync(p, JSON.stringify(a, null, 1));
    },
  },
  {
    name: 'corrupted-file',
    description: 'Flip one byte of a game file without updating the manifest.',
    expectCheck: 'manifest-integrity',
    rehash: false,
    apply: (c) => {
      const f = campaign(c.dir).files[0]!;
      const p = join(c.dir, 'campaign', f.path);
      const b = readFileSync(p);
      b[Math.floor(b.length / 2)] = b[Math.floor(b.length / 2)]! ^ 0xff;
      writeFileSync(p, b);
    },
  },
  {
    name: 'missing-artifact',
    description: 'Delete one matchup game file and its manifest entry.',
    expectCheck: 'campaign-rows',
    apply: (c) => {
      const f = campaign(c.dir).files[1]!;
      rmSync(join(c.dir, 'campaign', f.path));
    },
  },
  {
    name: 'source-mismatch',
    description: 'Verify the unmodified bundle against a different expected commit.',
    expectCheck: 'source-identity',
    extraArgs: () => ['--expect-commit', '0'.repeat(40)],
    apply: () => { },
  },
];

export interface BaselineResult {
  exitStatus: number | null;
  /** The untouched copy verified (pass or diagnostic), so a rejection below is caused by the change. */
  ok: boolean;
  failedChecks: string[];
  seconds: number;
}

function verifyCopy(o: { verifierCli: string; source: string }, dir: string, extra: string[]): { status: number | null; failedChecks: string[]; reasons: string[]; out: string } {
  const res = spawnSync(process.execPath, [o.verifierCli, '--evidence', dir, '--source', o.source, '--json', join(dir, '.verify.json'), '--quiet', '--inner', 'true', ...extra], { encoding: 'utf8', timeout: 30 * 60_000 });
  try {
    const rep = JSON.parse(readFileSync(join(dir, '.verify.json'), 'utf8')) as { checks: { name: string; ok: boolean; problems: string[] }[] };
    return { status: res.status, failedChecks: rep.checks.filter((x) => !x.ok).map((x) => x.name), reasons: rep.checks.filter((x) => !x.ok).flatMap((x) => x.problems.slice(0, 2)), out: res.stdout ?? '' };
  } catch {
    return { status: res.status, failedChecks: [], reasons: [(res.stdout ?? '').slice(-400), (res.stderr ?? '').slice(-400)], out: res.stdout ?? '' };
  }
}

/** Verify an untouched copy first: controls only mean something if the clean bundle is accepted. */
export function runBaseline(o: { evidence: string; source: string; verifierCli: string; log?: (s: string) => void }): BaselineResult {
  const t0 = performance.now();
  const dir = mkdtempSync(join(tmpdir(), 'dl-neg-baseline-'));
  try {
    cpSync(o.evidence, dir, { recursive: true });
    const r = verifyCopy(o, dir, []);
    const ok = r.status === 0 || r.status === 3 || r.status === 4;
    o.log?.(`${ok ? 'ok  ' : 'FAIL'} baseline: exit ${r.status}, failed checks ${r.failedChecks.join(', ') || 'none'}`);
    return { exitStatus: r.status, ok, failedChecks: r.failedChecks, seconds: Math.round((performance.now() - t0) / 1000) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function runControls(o: { evidence: string; source: string; verifierCli: string; only?: string[]; log?: (s: string) => void }): ControlResult[] {
  const log = o.log ?? (() => { });
  const plan = JSON.parse(readFileSync(join(o.source, 'plans', `${campaign(o.evidence).plan as unknown as string}.json`), 'utf8')) as PlanFile;
  const out: ControlResult[] = [];
  for (const ctl of CONTROLS) {
    if (o.only && !o.only.includes(ctl.name)) continue;
    const t0 = performance.now();
    const dir = mkdtempSync(join(tmpdir(), `dl-neg-${ctl.name}-`));
    try {
      cpSync(o.evidence, dir, { recursive: true });
      ctl.apply({ dir, src: o.source, plan });
      if (ctl.rehash !== false) rehash(dir);
      const res = verifyCopy(o, dir, ctl.extraArgs?.({ dir, src: o.source, plan }) ?? []);
      const { failedChecks, reasons } = res;
      const rejected = res.status === 1;
      const passed = rejected && failedChecks.includes(ctl.expectCheck);
      out.push({ name: ctl.name, description: ctl.description, expectCheck: ctl.expectCheck, exitStatus: res.status, rejected, failedChecks, reasons: reasons.slice(0, 6), passed, seconds: Math.round((performance.now() - t0) / 1000) });
      log(`${passed ? 'ok  ' : 'FAIL'} ${ctl.name}: exit ${res.status}, failed checks ${failedChecks.join(', ') || 'none'}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return out;
}
