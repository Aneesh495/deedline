// Writes plans/eval-v1.json from the matchup table in docs/EXPERIMENT_PLAN.md
// (version 1). Model ids are read from the committed model files so the plan
// pins exact bytes. Rerunning must produce an identical file.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const modelId = (p) => JSON.parse(readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')).id;
const models = {};
for (const r of ['A', 'B', 'C']) models[`L-${r}`] = { path: `models/L-${r}.model.json`, id: modelId(`models/L-${r}.model.json`) };

const tuned = (i) => ({ kind: 'heuristic', id: `tuned-${i}` });
const field = (n) => Array.from({ length: n - 1 }, (_, i) => tuned(i + 1));
const learned = (r, extra = {}) => ({ kind: 'learned', id: `L-${r}`, model: `L-${r}`, ...extra });

const m = [];
for (const r of ['A', 'B', 'C']) m.push({ id: `p4-L-${r}`, tags: ['primary', 'H1', `run-${r}`], board: 'harbor', players: 4, clusters: 200, candidate: learned(r), field: field(4) });
for (const r of ['A', 'B', 'C']) m.push({ id: `p2-L-${r}`, tags: ['H2', `run-${r}`], board: 'harbor', players: 2, clusters: 200, candidate: learned(r), field: field(2) });
m.push({ id: 'p4-search', tags: ['H3'], board: 'harbor', players: 4, clusters: 60, candidate: { kind: 'search', id: 'search' }, field: field(4) });
m.push({ id: 'p4-tuned-self', tags: ['calibration'], board: 'harbor', players: 4, clusters: 150, candidate: { kind: 'heuristic', id: 'tuned-cand' }, field: field(4) });
m.push({ id: 'p4-default', tags: ['ablation', 'tuning'], board: 'harbor', players: 4, clusters: 200, candidate: { kind: 'heuristic', id: 'default', base: 'default' }, field: field(4) });
m.push({ id: 'p4-random', tags: ['baseline'], board: 'harbor', players: 4, clusters: 50, candidate: { kind: 'random', id: 'random' }, field: field(4) });
m.push({ id: 'p4-tuned-notrade', tags: ['ablation', 'trade'], board: 'harbor', players: 4, clusters: 150, candidate: { kind: 'heuristic', id: 'tuned-notrade', params: { trade: false } }, field: field(4) });
m.push({ id: 'p4-tuned-nomodel', tags: ['ablation', 'opponent-model'], board: 'harbor', players: 4, clusters: 150, candidate: { kind: 'heuristic', id: 'tuned-nomodel', params: { modelOpponents: false } }, field: field(4) });
m.push({ id: 'p4-L-A-notrade', tags: ['ablation', 'trade'], board: 'harbor', players: 4, clusters: 150, candidate: learned('A', { id: 'L-A-notrade', params: { trade: false } }), field: field(4) });
for (const n of [3, 5, 6]) m.push({ id: `p${n}-L-A`, tags: ['seat-count'], board: 'harbor', players: n, clusters: 80, candidate: learned('A'), field: field(n) });
for (const r of ['B', 'C']) m.push({ id: `p3-L-${r}`, tags: ['seat-count', `run-${r}`], board: 'harbor', players: 3, clusters: 80, candidate: learned(r), field: field(3) });
m.push({ id: 'p4-L-A-meridian', tags: ['board-transfer'], board: 'meridian', players: 4, clusters: 100, candidate: learned('A'), field: field(4) });
m.push({ id: 'p4-selfplay-L', tags: ['league', 'coalition'], board: 'harbor', players: 4, clusters: 100, candidate: learned('A'), field: [learned('B'), learned('C'), learned('A', { id: 'L-A-2' })] });
m.push({ id: 'p4-rich-poor', tags: ['comeback', 'variant-setup'], board: 'harbor', players: 4, clusters: 100, candidate: { kind: 'heuristic', id: 'tuned-rich' }, field: [tuned('poor-1'), tuned('poor-2'), tuned('poor-3')], cashDelta: [500, -250, -250, -250] });
m.push({ id: 'p4-tuned-league', tags: ['stall'], board: 'harbor', players: 4, clusters: 200, roundCap: 300, candidate: { kind: 'heuristic', id: 'tuned-cand' }, field: field(4) });
m.push({ id: 'p4-tiers', tags: ['skill-tiers'], board: 'harbor', players: 4, clusters: 100, candidate: learned('A'), field: [{ kind: 'random', id: 'random' }, { kind: 'heuristic', id: 'default', base: 'default' }, tuned(1)] });

// Decision constants and the replay-probe rule are frozen with the plan so
// the summarizer and the verifier read the same values.
const endpoints = {
  h1Matchups: ['p4-L-A', 'p4-L-B', 'p4-L-C'],
  h1LowerBound: 0.28,
  h1FairShare: 0.25,
  h2Matchups: ['p2-L-A', 'p2-L-B', 'p2-L-C'],
  h2LowerBound: 0.5,
  h3Matchup: 'p4-search',
  h3LowerBound: 0.25,
  calibrationMatchup: 'p4-tuned-self',
  calibrationShare: 0.25,
  minCompletedGames: 10000,
  stallCapRate: 0.2,
};
const probes = { modulus: 61, perMatchup: 2 };
const plan = { schema: 'deedline.plan/1', id: 'eval-v1', protocol: 'docs/EXPERIMENT_PLAN.md version 1', seedGroup: 'eval-v1', roundCap: 200, endpoints, probes, models, matchups: m };
mkdirSync(new URL('../plans/', import.meta.url), { recursive: true });
writeFileSync(new URL('../plans/eval-v1.json', import.meta.url), JSON.stringify(plan, null, 1) + '\n');
console.log('games', m.reduce((a, x) => a + x.clusters * x.players, 0), 'matchups', m.length);
