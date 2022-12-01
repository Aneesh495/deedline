# Experiment plan, version 1

Status: frozen on 2026-12-03 before any training run of the full profile and before any evaluation game of the seed group `eval-v1`. Any change to hypotheses, workloads, thresholds or exclusions requires a version 2 of this file, and results under version 1 are kept.

## Questions

1. Does a value network trained from random initialization by the self-play protocol below choose better moves than the tuned hand-written heuristic, measured by actual game wins?
2. Does determinized search on top of the heuristic help?
3. Which mechanisms carry the strength of each agent: trading, auction bidding, opponent modeling, tuning?
4. Do games stall or collapse into degenerate play, do trades shift the game against non-participants, and how often do poor starting positions come back?

## Agents

| Label | Definition |
|---|---|
| `random` | `RandomAgent`: uniform over enumerated legal commands, biased to progress |
| `default` | `HeuristicAgent` with `DEFAULT_HEURISTIC` (untuned) |
| `tuned` | `HeuristicAgent` with `TUNED_HEURISTIC` from `packages/agents/tuned/heuristic-v1.json` (coordinate search, 7,680 games, seed group `tune-v1`) |
| `tuned-notrade` | `tuned` with `trade: false` |
| `tuned-nomodel` | `tuned` with `modelOpponents: false` |
| `search` | `SearchAgent`, 24 rollouts per key decision, 12-turn horizon, heuristic helper |
| `L-A`, `L-B`, `L-C` | `LearnedAgent` with the final model of training runs A, B, C |
| `L-*-notrade` | the learned agent with `trade: false` |

## Training protocol (full profile)

Defined in `packages/arena/src/profiles.ts` (`full`). Three independent runs with seeds `train-A`, `train-B`, `train-C`; each starts from random initialization (`Mlp` seeded `init:<seed>`).

- Network: encoder `enc-2` (441 inputs on both 40-space boards), hidden layers 128 and 64 with ReLU, 6 outputs (one per seat slot), masked softmax.
- Stage 1: 1,200 games among heuristic styles (standard, builder, hoarder, bidder, cautious trader, no-trade; 6% random seats). Observations at turn starts kept with probability 0.25, labeled with the winner.
- Stage 2: 4,800 games. League mix per game: 50% all seats learned (current network), 35% one or more learned seats with heuristic styles, 15% learned seats against recent checkpoints. Exploration epsilon 0.15 decaying to 0.02. TD(lambda) targets with lambda 0.7.
- Boards: Harbor 80%, Meridian 20%. Seat counts 2/3/4/5/6 with weights 0.15/0.2/0.4/0.1/0.15. Games capped at 150 rounds; capped games produce no targets.
- Optimization: Adam, learning rate 1e-3, batch 256, 40 steps per 48-game iteration, replay buffer of 60,000 samples.
- Model selection: the final model of each run is evaluated. No checkpoint is chosen by looking at evaluation games.

## Evaluation workloads (seed group `eval-v1`)

A cluster is one seed played once per seat rotation, so the candidate sits in every position. Clusters are the independent units for confidence intervals. All games use the Harbor board and the classic profile unless stated. Cap: 200 rounds (turn cap 200 x players). A capped game counts as attempted and not won for every seat.

| Matchup id | Candidate vs field | Players | Clusters | Games |
|---|---|---|---|---|
| `p4-L-A`, `p4-L-B`, `p4-L-C` | learned vs 3 tuned | 4 | 200 each | 2,400 |
| `p2-L-A`, `p2-L-B`, `p2-L-C` | learned vs tuned | 2 | 200 each | 1,200 |
| `p4-search` | search vs 3 tuned | 4 | 60 | 240 |
| `p4-tuned-self` | tuned vs 3 tuned (calibration, expect 0.25) | 4 | 150 | 600 |
| `p4-default` | default vs 3 tuned | 4 | 200 | 800 |
| `p4-random` | random vs 3 tuned | 4 | 50 | 200 |
| `p4-tuned-notrade` | tuned-notrade vs 3 tuned | 4 | 150 | 600 |
| `p4-tuned-nomodel` | tuned-nomodel vs 3 tuned | 4 | 150 | 600 |
| `p4-L-A-notrade` | L-A-notrade vs 3 tuned | 4 | 150 | 600 |
| `p3-L-A`, `p5-L-A`, `p6-L-A` | L-A vs tuned, other table sizes | 3, 5, 6 | 80 each | 1,120 |
| `p3-L-B`, `p3-L-C` | L-B, L-C vs 2 tuned | 3 | 80 each | 480 |
| `p4-L-A-meridian` | L-A vs 3 tuned on Meridian | 4 | 100 | 400 |
| `p4-selfplay-L` | L-A vs L-B, L-C, L-A (league table, coalition study) | 4 | 100 | 400 |
| `p4-rich-poor` | tuned with +500 start vs 3 tuned with -250 (variant setup) | 4 | 100 | 400 |
| `p4-tuned-league` | tuned vs 3 tuned, 300 rounds cap (stall study) | 4 | 200 | 800 |
| `p4-tiers` | L-A vs random, default, tuned (skill tiers) | 4 | 100 | 400 |

Total declared: 11,240 games. The plan file `plans/eval-v1.json` is the authoritative list; the verifier recomputes its total and requires at least 10,000 completed (finished, not capped or failed) games across all matchups for the workload gate. Completed and attempted counts are reported separately.

## Endpoints and decision rules

Primary (H1): pooled win rate of `L-A`, `L-B`, `L-C` in the three `p4-L-*` matchups. Null: 0.25 (fair share). Success requires both:

- the cluster-bootstrap 95% lower bound of the pooled win rate exceeds **0.28** (three points above fair share, the practical-significance margin), and
- each run's point estimate exceeds 0.25.

If either condition fails, the result is reported as a failure of H1. There is no second attempt under version 1.

Secondary (H2): pooled heads-up win rate of the learned runs against `tuned`, lower bound above 0.50.

Secondary (H3): `search` win rate lower bound above 0.25.

Calibration check: `p4-tuned-self` must contain 0.25 in its 95% interval; if it does not, the seat rotation or harness is suspect and all results are flagged.

Descriptive endpoints, each reported with 95% intervals: mean rank, cap rate, mean game length in rounds, trades per game, auctions per game, bankruptcies, fallbacks and illegal commands per game (expected 0 for heuristics), wall time per decision.

Stall and collapse: a matchup is flagged degenerate if more than 20% of its games are capped. Collapse in learned play is flagged if trades per game in `p4-selfplay-L` fall below 10% of the tuned self-play rate, or if purchases per game fall below half.

Coalition: in `p4-selfplay-L` and the `p4-L-*` games, compare the eventual win rate of seats that took part in an accepted trade with seats that did not, within the same games; report the difference with a cluster bootstrap interval. This is observational, not causal.

Rich and poor seats: the comeback rate is the share of `p4-rich-poor` games won by a seat that started with the -250 handicap.

## Exclusions

None. Failed games (worker errors) are reported and count as attempted. No game, seed or cluster may be dropped after results are seen.

## Hardware and resources

Apple M2 (8 cores), 16 GiB memory, macOS, Node.js 24, CPU only, 7 worker threads. Storage ceiling for training artifacts and evidence: 3 GB inside the 5 GB project budget. No paid or remote compute.

## Profiles

- `diag`: 192 training games, small network, used by CI and smoke tests. Its outputs are labeled diagnostic and cannot satisfy any endpoint.
- `full`: the protocol above. `make acceptance PROFILE=full` runs the full evaluation plan; `PROFILE=diag` runs a reduced plan into a separately named evidence directory that cannot set acceptance to passed.
