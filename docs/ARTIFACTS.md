# Evidence bundle format

`make acceptance RUN_ID=<id> PROFILE=full` writes `evidence/<id>/` (a diagnostic run writes `evidence/diag-<id>/`). Large bundles are published as release assets with their SHA-256; summaries are committed under [`results/`](results/).

| Path | Content | Produced by |
|---|---|---|
| `SOURCE_INPUTS.json` | commit, dirty flag, SHA-256 of every tracked source, plan, model and tool file | `tools/acceptance.ts` |
| `ENVIRONMENT.json` | Node version, OS, CPU, memory, worker count, direct and transitive dependency versions with licenses | acceptance |
| `DATASETS.json` | boards with hashes, rule profiles, model ids and file hashes, tuned baseline hash, pinned external sources | acceptance |
| `COMMANDS.jsonl` | every step: command, exit status, start time, duration | acceptance |
| `RESOURCES.jsonl` | samples every 30 s: load, free memory, process memory, bundle size | acceptance |
| `logs/*.log` | stdout and stderr of each step | acceptance |
| `tests/vitest.json` | full test report | vitest |
| `training/L-*/` | configuration, per-iteration log, manifest, source commit for each training run | copied from `models/training` |
| `campaign/campaign.json` | plan id and hash, requested and completed counts, failures, model ids and hashes, per-matchup file hashes | arena |
| `campaign/games/<matchup>.jsonl.gz` | one row per game: matchup, cluster, rotation, candidate seat, turn cap, handicap, wall time, full game record with command list | arena |
| `campaign/SUMMARY.json`, `campaign/REPORT.md` | endpoint estimates and tables | arena summarizer |
| `live/walkthrough.json` | room id, invite check, journal header and entries, revealed seed, client messages captured in the browsers, on-screen final ledger, screenshot list | browser walkthrough |
| `live/screenshots/*.png` | screenshots taken during the walkthrough | browser walkthrough |
| `usability/*.json`, `usability/*.png` | first-session task metrics on desktop and phone | browser usability tasks |
| `stress/stress.json` | rooms, reconnects, restarts, replay checks, memory samples | `tools/stress.ts` |
| `ACCEPTANCE.json` | claimed endpoint values and gate statuses (`passed`, `failed`, `blocked`, `unverified`) with evidence paths | acceptance |
| `MANIFEST.json` | SHA-256 and size of every file above | acceptance |
| `VERIFY.json` | verifier report: each check, its gates, problems, recomputed values, verdict | verifier |
| `NEGATIVE_CONTROLS.json` | each tampering control, the verifier's exit status and failed checks | negative controls |

## Game record (`deedline.gamerecord/1`)

`gameId`, `seed`, `board`, `rules`, `seats` (agent id and kind), `status` (`finished` or `capped`), `winner`, `order`, `ranks` (1 is best; survivors of capped games ordered by net worth), `eliminated` (in order), `turns`, `commands`, `finalCash`, `finalNetWorth`, `counts` (events by type), `perSeat` (trades, offers, purchases, auction wins and spend, discount below list price, builds, mortgages, debts, elimination turn, lowest cash, first completed set turn), `fallbacks`, `illegal`, `decisionMs` per seat, `finalHash`, and `actions` (every `(seat, action)` in order) so the game can be replayed exactly.

## Verdicts

`make verify EVIDENCE=<dir>` returns a nonzero make status when the verifier rejects a bundle or acceptance is incomplete. For the exact verifier exit code, run `node packages/verifier/src/cli.ts --evidence <dir> --source .`. The CLI exits 0 when full verification and all acceptance gates pass, 3 for a sound diagnostic bundle, 4 for a sound full bundle with open gates, 1 when verification fails, and 2 for a usage error.
