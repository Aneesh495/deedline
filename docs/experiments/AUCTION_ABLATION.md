# Deed auction ablation, version 1

## Protocol

Which outcomes change when one seat stops bidding on deeds? The control uses four tuned heuristics. The ablation sets the candidate's `bidFactor` to zero. Both arms use the same agent code and parameters for direct purchases, building auctions, trading, mortgages and cash management. The [policy](../../packages/agents/src/heuristic.ts) applies the multiplier only to deed auctions. The comparison measures this specific policy change, including its effects on other seats' asset prices.

The [frozen plan](../../plans/auction-ablation-v1.json) schedules 150 independent seed clusters per arm and rotates the candidate through four seats per cluster. Each arm has 600 attempts on Harbor with the classic profile and a cap of 200 rounds. Any error remains part of the attempted workload. A capped game has no winner. No seeds, rotations or games are excluded. The clusters in the two arms are independent of one another and of `eval-v1`.

The primary endpoint is the candidate's win-rate difference in percentage points, tuned minus no deed bids. Decision rule: the lower bound of the 95% cluster-bootstrap interval must exceed two percentage points. Secondary endpoints are the candidate's auction spend, auction wins, ranks, and the cap rate. The comparison is descriptive if the scheduled rows or any required cluster rotations are missing. A positive result applies to the tuned policy in the declared field.

## Run

```sh
node tools/auction-study.ts --out runs/auction-ablation-v1
node tools/auction-study.ts --out runs/auction-ablation-v1 --report-only
```

The output includes its exact source commit, plan hash, raw game shards, and report. Reporting checks every scheduled seat assignment and audits twelve manifest-selected replays per arm. Use a fresh output directory for a separate run.
