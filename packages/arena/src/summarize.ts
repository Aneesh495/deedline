// Result summarizer for a campaign directory.
//
// Reads raw game rows, computes the endpoints declared in the experiment
// plan and writes SUMMARY.json and REPORT.md. The numbers here are a report,
// not a verdict: the verifier package recomputes the decisive quantities
// from the same raw rows with its own code and ignores this file's claims.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import type { GameRecord } from '@deedline/agents';
import type { CampaignRow, CampaignSummary, Plan } from './campaign.ts';
import { clusterBootstrap, mean, quantile, wilson } from './stats.ts';

export interface Endpoints {
  h1Matchups: string[];
  h1LowerBound: number;
  h1FairShare: number;
  h2Matchups: string[];
  h2LowerBound: number;
  h3Matchup: string;
  h3LowerBound: number;
  calibrationMatchup: string;
  calibrationShare: number;
  minCompletedGames: number;
  stallCapRate: number;
}

/** Decision constants frozen in experiment plan version 1. */
export const ENDPOINTS_V1: Endpoints = {
  h1Matchups: ['p4-L-A', 'p4-L-B', 'p4-L-C'],
  h1LowerBound: 0.28,
  h1FairShare: 0.25,
  h2Matchups: ['p2-L-A', 'p2-L-B', 'p2-L-C'],
  h2LowerBound: 0.5,
  h3Matchup: 'p4-search',
  h3LowerBound: 0.25,
  calibrationMatchup: 'p4-tuned-self',
  calibrationShare: 0.25,
  minCompletedGames: 10_000,
  stallCapRate: 0.2,
};

export function readRows(dir: string, summary: CampaignSummary): CampaignRow[] {
  const rows: CampaignRow[] = [];
  for (const f of summary.files) {
    const text = gunzipSync(readFileSync(join(dir, f.path))).toString('utf8');
    for (const line of text.split('\n')) if (line.trim()) rows.push(JSON.parse(line) as CampaignRow);
  }
  return rows;
}

export interface MatchupStats {
  matchup: string;
  tags: string[];
  players: number;
  planned: number;
  records: number;
  failed: number;
  finished: number;
  capped: number;
  capRate: number;
  wins: number;
  winRate: number;
  wilson: { lo: number; hi: number };
  bootstrap: { lo: number; hi: number; clusters: number };
  fairShare: number;
  meanRank: number;
  meanRounds: number;
  medianRounds: number;
  tradesPerGame: number;
  auctionsPerGame: number;
  buysPerGame: number;
  bankruptciesPerGame: number;
  fallbacksPerGame: number;
  illegalPerGame: number;
  candidateMsPerGame: number;
  candidateTradeShare: number;
  stalled: boolean;
}

function rec(r: CampaignRow): GameRecord {
  return r.record as GameRecord;
}

export function matchupStats(plan: Plan, rows: CampaignRow[], failures: string[], seed: string): MatchupStats[] {
  const out: MatchupStats[] = [];
  for (const m of plan.matchups) {
    const rs = rows.filter((r) => r.matchup === m.id);
    if (!rs.length && !failures.some((f) => f.startsWith(`${m.id}/`))) continue;
    const failed = failures.filter((f) => f.startsWith(`${m.id}/`)).length;
    const attempted = rs.length + failed;
    const finished = rs.filter((r) => rec(r).status === 'finished');
    const wins = rs.filter((r) => rec(r).winner === r.candidateSeat).length;
    const units = rs.map((r) => ({ cluster: r.cluster, num: rec(r).winner === r.candidateSeat ? 1 : 0, den: 1 }));
    for (const f of failures.filter((x) => x.startsWith(`${m.id}/`))) {
      const [, c] = f.split('/');
      units.push({ cluster: `${plan.seedGroup}/${m.id}/${c}`, num: 0, den: 1 });
    }
    const bs = clusterBootstrap(units, 2000, `${seed}:${m.id}`);
    const w = wilson(wins, attempted);
    const rounds = rs.map((r) => rec(r).turns / m.players);
    const per = (f: (g: GameRecord, r: CampaignRow) => number) => mean(rs.map((r) => f(rec(r), r)));
    out.push({
      matchup: m.id,
      tags: m.tags,
      players: m.players,
      planned: m.clusters * m.players,
      records: rs.length,
      failed,
      finished: finished.length,
      capped: rs.length - finished.length,
      capRate: rs.length ? (rs.length - finished.length) / rs.length : NaN,
      wins,
      winRate: attempted ? wins / attempted : NaN,
      wilson: { lo: w.lo, hi: w.hi },
      bootstrap: { lo: bs.lo, hi: bs.hi, clusters: bs.clusters },
      fairShare: 1 / m.players,
      meanRank: per((g, r) => g.ranks[r.candidateSeat]!),
      meanRounds: mean(rounds),
      medianRounds: quantile(rounds, 0.5),
      tradesPerGame: per((g) => g.counts.trade ?? 0),
      auctionsPerGame: per((g) => g.counts.auctionStart ?? 0),
      buysPerGame: per((g) => g.counts.buy ?? 0),
      bankruptciesPerGame: per((g) => g.counts.bankrupt ?? 0),
      fallbacksPerGame: per((g) => g.fallbacks),
      illegalPerGame: per((g) => g.illegal),
      candidateMsPerGame: per((g, r) => g.decisionMs[r.candidateSeat] ?? 0),
      candidateTradeShare: per((g, r) => ((g.perSeat?.[r.candidateSeat]?.trades ?? 0) > 0 ? 1 : 0)),
      stalled: rs.length ? (rs.length - finished.length) / rs.length > ENDPOINTS_V1.stallCapRate : false,
    });
  }
  return out;
}

export interface PooledResult {
  matchups: string[];
  games: number;
  wins: number;
  rate: number;
  lo: number;
  hi: number;
  perRun: { matchup: string; rate: number }[];
}

export function pooled(plan: Plan, rows: CampaignRow[], ids: string[], seed: string): PooledResult {
  const rs = rows.filter((r) => ids.includes(r.matchup));
  const units = rs.map((r) => ({ cluster: r.cluster, num: rec(r).winner === r.candidateSeat ? 1 : 0, den: 1 }));
  const bs = clusterBootstrap(units, 4000, `${seed}:pooled:${ids.join(',')}`);
  void plan;
  return {
    matchups: ids,
    games: rs.length,
    wins: units.reduce((a, u) => a + u.num, 0),
    rate: bs.est,
    lo: bs.lo,
    hi: bs.hi,
    perRun: ids.map((id) => {
      const x = rs.filter((r) => r.matchup === id);
      return { matchup: id, rate: x.length ? x.filter((r) => rec(r).winner === r.candidateSeat).length / x.length : NaN };
    }),
  };
}

/** Within-game comparison of seats that traded against seats that did not (observational). */
export function coalition(rows: CampaignRow[], ids: string[], seed: string): { traders: number; others: number; diff: number; lo: number; hi: number; games: number } {
  const rs = rows.filter((r) => ids.includes(r.matchup) && rec(r).status === 'finished' && (rec(r).counts.trade ?? 0) > 0 && Array.isArray(rec(r).perSeat));
  const byCluster = new Map<string, { tw: number; tn: number; ow: number; on: number }>();
  for (const r of rs) {
    const g = rec(r);
    const c = byCluster.get(r.cluster) ?? { tw: 0, tn: 0, ow: 0, on: 0 };
    g.perSeat.forEach((st, seat) => {
      const won = g.winner === seat ? 1 : 0;
      if (st.trades > 0) {
        c.tn++;
        c.tw += won;
      } else {
        c.on++;
        c.ow += won;
      }
    });
    byCluster.set(r.cluster, c);
  }
  const cl = [...byCluster.values()];
  const stat = (xs: typeof cl) => {
    const s = xs.reduce((a, c) => ({ tw: a.tw + c.tw, tn: a.tn + c.tn, ow: a.ow + c.ow, on: a.on + c.on }), { tw: 0, tn: 0, ow: 0, on: 0 });
    return { t: s.tn ? s.tw / s.tn : NaN, o: s.on ? s.ow / s.on : NaN };
  };
  const base = stat(cl);
  const diffs: number[] = [];
  let st = 0x9e3779b9 ^ seed.length;
  const rnd = () => {
    st = (Math.imul(st ^ (st >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0;
    return st / 0x100000000;
  };
  for (let k = 0; k < 2000 && cl.length > 1; k++) {
    const sample = Array.from({ length: cl.length }, () => cl[Math.floor(rnd() * cl.length)]!);
    const s = stat(sample);
    if (Number.isFinite(s.t - s.o)) diffs.push(s.t - s.o);
  }
  diffs.sort((a, b) => a - b);
  return { traders: base.t, others: base.o, diff: base.t - base.o, lo: diffs.length ? quantile(diffs, 0.025) : NaN, hi: diffs.length ? quantile(diffs, 0.975) : NaN, games: rs.length };
}

export interface Studies {
  firstSetWins: { games: number; share: number };
  auctionDiscount: { auctions: number; meanDiscount: number };
  minCashOfWinners: { median: number; p10: number };
  minCashOfLosers: { median: number; p10: number };
  richPoor: { games: number; richWins: number; poorWins: number; poorShare: number } | null;
  firstSetTurnMedian: number;
}

export function studies(rows: CampaignRow[]): Studies {
  const fin = rows.filter((r) => rec(r).status === 'finished' && rec(r).perSeat);
  let firstSet = 0;
  let firstSetWon = 0;
  const firstTurns: number[] = [];
  const winMin: number[] = [];
  const loseMin: number[] = [];
  let auctions = 0;
  let discount = 0;
  for (const r of fin) {
    const g = rec(r);
    let best: number | null = null;
    let seatBest = -1;
    g.perSeat.forEach((st, seat) => {
      if (st.firstSetTurn !== null && (best === null || st.firstSetTurn < best)) {
        best = st.firstSetTurn;
        seatBest = seat;
      }
      (g.winner === seat ? winMin : loseMin).push(st.minCash);
      auctions += st.auctionWins;
      discount += st.auctionDiscount;
    });
    if (best !== null) {
      firstSet++;
      firstTurns.push(best);
      if (g.winner === seatBest) firstSetWon++;
    }
  }
  const rp = rows.filter((r) => r.matchup === 'p4-rich-poor');
  let richPoor: Studies['richPoor'] = null;
  if (rp.length) {
    let rich = 0;
    let poor = 0;
    for (const r of rp) {
      const g = rec(r);
      if (g.winner === null) continue;
      if ((r.cashDelta?.[g.winner] ?? 0) > 0) rich++;
      else poor++;
    }
    richPoor = { games: rp.length, richWins: rich, poorWins: poor, poorShare: poor / rp.length };
  }
  return {
    firstSetWins: { games: firstSet, share: firstSet ? firstSetWon / firstSet : NaN },
    auctionDiscount: { auctions, meanDiscount: auctions ? discount / auctions : NaN },
    minCashOfWinners: { median: quantile(winMin, 0.5), p10: quantile(winMin, 0.1) },
    minCashOfLosers: { median: quantile(loseMin, 0.5), p10: quantile(loseMin, 0.1) },
    richPoor,
    firstSetTurnMedian: quantile(firstTurns, 0.5),
  };
}

export interface Summary {
  schema: 'deedline.summary/1';
  plan: string;
  protocol: string;
  attempted: number;
  records: number;
  completed: number;
  capped: number;
  failed: number;
  matchups: MatchupStats[];
  h1: PooledResult & { pass: boolean };
  h2: PooledResult & { pass: boolean };
  h3: { rate: number; lo: number; hi: number; pass: boolean } | null;
  calibration: { rate: number; lo: number; hi: number; pass: boolean } | null;
  coalition: ReturnType<typeof coalition>;
  coalitionLeague: ReturnType<typeof coalition>;
  studies: Studies;
  workloadPass: boolean;
}

export function summarize(dir: string, plan: Plan, seed = 'summary-v1'): Summary {
  const camp = JSON.parse(readFileSync(join(dir, 'campaign.json'), 'utf8')) as CampaignSummary;
  const rows = readRows(dir, camp);
  const failures = camp.failures.map((f) => f.gameId);
  const ms = matchupStats(plan, rows, failures, seed);
  const E: Endpoints = (plan as Plan & { endpoints?: Endpoints }).endpoints ?? ENDPOINTS_V1;
  const h1 = pooled(plan, rows, E.h1Matchups, seed);
  const h2 = pooled(plan, rows, E.h2Matchups, seed);
  const h3m = ms.find((x) => x.matchup === E.h3Matchup);
  const cal = ms.find((x) => x.matchup === E.calibrationMatchup);
  const completed = rows.filter((r) => rec(r).status === 'finished').length;
  return {
    schema: 'deedline.summary/1',
    plan: plan.id,
    protocol: plan.protocol,
    attempted: camp.requested,
    records: rows.length,
    completed,
    capped: rows.length - completed,
    failed: failures.length,
    matchups: ms,
    h1: { ...h1, pass: h1.lo > E.h1LowerBound && h1.perRun.every((x) => x.rate > E.h1FairShare) },
    h2: { ...h2, pass: h2.lo > E.h2LowerBound },
    h3: h3m ? { rate: h3m.winRate, lo: h3m.bootstrap.lo, hi: h3m.bootstrap.hi, pass: h3m.bootstrap.lo > E.h3LowerBound } : null,
    calibration: cal ? { rate: cal.winRate, lo: cal.bootstrap.lo, hi: cal.bootstrap.hi, pass: cal.bootstrap.lo <= E.calibrationShare && cal.bootstrap.hi >= E.calibrationShare } : null,
    coalition: coalition(rows, [...E.h1Matchups], seed),
    coalitionLeague: coalition(rows, ['p4-selfplay-L'], seed),
    studies: studies(rows),
    workloadPass: completed >= E.minCompletedGames,
  };
}

const pct = (x: number) => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : 'n/a');
const num = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : 'n/a');

export function reportMarkdown(s: Summary, runId: string, commit: string): string {
  const L: string[] = [];
  L.push(`# Evaluation report: ${s.plan} (run ${runId})`, '');
  L.push(`Executable source commit \`${commit}\`. Protocol: ${s.protocol}. Generated by \`packages/arena/src/summarize.ts\`; decisive numbers are recomputed independently by \`packages/verifier\`.`, '');
  L.push(`Attempted ${s.attempted} games, ${s.records} records, ${s.completed} finished, ${s.capped} capped (censored, counted as not won), ${s.failed} failed.`, '');
  L.push('## Primary and secondary endpoints', '');
  L.push('| Endpoint | Games | Win rate | 95% CI (cluster bootstrap) | Criterion | Result |', '|---|---|---|---|---|---|');
  L.push(`| H1 learned vs 3 tuned, pooled | ${s.h1.games} | ${pct(s.h1.rate)} | ${pct(s.h1.lo)} to ${pct(s.h1.hi)} | lower bound > 28% and each run > 25% | ${s.h1.pass ? 'met' : 'not met'} |`);
  for (const r of s.h1.perRun) L.push(`| H1 ${r.matchup} | | ${pct(r.rate)} | | > 25% | ${r.rate > 0.25 ? 'above' : 'below'} |`);
  L.push(`| H2 learned vs tuned, heads-up pooled | ${s.h2.games} | ${pct(s.h2.rate)} | ${pct(s.h2.lo)} to ${pct(s.h2.hi)} | lower bound > 50% | ${s.h2.pass ? 'met' : 'not met'} |`);
  if (s.h3) L.push(`| H3 search vs 3 tuned | | ${pct(s.h3.rate)} | ${pct(s.h3.lo)} to ${pct(s.h3.hi)} | lower bound > 25% | ${s.h3.pass ? 'met' : 'not met'} |`);
  if (s.calibration) L.push(`| Calibration tuned vs 3 tuned | | ${pct(s.calibration.rate)} | ${pct(s.calibration.lo)} to ${pct(s.calibration.hi)} | interval contains 25% | ${s.calibration.pass ? 'met' : 'not met'} |`);
  L.push('', '## All matchups', '');
  L.push('| Matchup | Players | Games | Finished | Cap rate | Wins | Win rate | 95% CI | Fair | Mean rank | Mean rounds | Trades/game | Auctions/game | Fallbacks/game | Candidate ms/game |');
  L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const m of s.matchups) {
    L.push(`| ${m.matchup} | ${m.players} | ${m.records}/${m.planned} | ${m.finished} | ${pct(m.capRate)}${m.stalled ? ' (stall flag)' : ''} | ${m.wins} | ${pct(m.winRate)} | ${pct(m.bootstrap.lo)} to ${pct(m.bootstrap.hi)} | ${pct(m.fairShare)} | ${num(m.meanRank, 2)} | ${num(m.meanRounds)} | ${num(m.tradesPerGame, 2)} | ${num(m.auctionsPerGame, 2)} | ${num(m.fallbacksPerGame, 2)} | ${num(m.candidateMsPerGame, 0)} |`);
  }
  L.push('', '## Coalition (observational)', '');
  const c = s.coalition;
  L.push(`In ${c.games} finished H1 games with at least one trade, seats that took part in a trade won ${pct(c.traders)} of the time and seats that did not won ${pct(c.others)}; difference ${pct(c.diff)} (95% CI ${pct(c.lo)} to ${pct(c.hi)}).`);
  const cl = s.coalitionLeague;
  L.push(`Learned-only league (p4-selfplay-L): traders ${pct(cl.traders)}, non-traders ${pct(cl.others)}, difference ${pct(cl.diff)} (95% CI ${pct(cl.lo)} to ${pct(cl.hi)}), ${cl.games} games.`);
  L.push('', '## Studies', '');
  const st = s.studies;
  L.push(`- The first seat to complete a color set won ${pct(st.firstSetWins.share)} of ${st.firstSetWins.games} finished games; median turn of the first completed set ${num(st.firstSetTurnMedian, 0)}.`);
  L.push(`- Deed auctions won: ${st.auctionDiscount.auctions}; mean price below list ${num(st.auctionDiscount.meanDiscount, 1)}.`);
  L.push(`- Lowest cash reached: winners median ${num(st.minCashOfWinners.median, 0)} (10th percentile ${num(st.minCashOfWinners.p10, 0)}), others median ${num(st.minCashOfLosers.median, 0)}.`);
  if (st.richPoor) L.push(`- Rich and poor seats (variant setup, +500 vs -250): rich seat won ${st.richPoor.richWins} of ${st.richPoor.games}; the three poor seats together won ${st.richPoor.poorWins} (${pct(st.richPoor.poorShare)}).`);
  L.push('', `Workload: ${s.completed} finished games against a requirement of 10,000: ${s.workloadPass ? 'met' : 'not met'}.`);
  return L.join('\n') + '\n';
}

export function writeSummary(dir: string, plan: Plan, runId: string, commit: string): Summary {
  const s = summarize(dir, plan);
  writeFileSync(join(dir, 'SUMMARY.json'), JSON.stringify(s, null, 1));
  writeFileSync(join(dir, 'REPORT.md'), reportMarkdown(s, runId, commit));
  return s;
}
