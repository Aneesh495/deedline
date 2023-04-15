# Model card: Deedline value networks L-A, L-B, L-C

## What they are

Three independently trained multilayer perceptrons that estimate, from one seat's observation, the probability that each seat at the table wins. They are used by `LearnedAgent` to compare candidate moves and by the experimental bot in rooms.

| Field | Value |
|---|---|
| Architecture | 441 inputs, ReLU hidden layers of 128 and 64, 6 outputs (viewer-relative seat slots), masked softmax |
| Parameters | 65,222 float32 values |
| Encoder | `enc-2` ([`encode.ts`](../packages/agents/src/learned/encode.ts)): table summary, frame type, per-seat cash, net worth, liquidation, jail, income, rent exposure, completed sets, hand-built position value share; per-deed owner slot, mortgage and level; per-group ownership shares |
| Files | [`models/L-A.model.json`](../models/L-A.model.json), [`L-B`](../models/L-B.model.json), [`L-C`](../models/L-C.model.json) |
| Ids | L-A `877e776c...`, L-B `17f640b4...`, L-C `fc0aeae2...` (full ids in [`plans/eval-v1.json`](../plans/eval-v1.json)) |
| Training records | [`models/training/`](../models/training/): configuration, per-iteration log (loss, gradient norm, parameter change, games, seeds), manifest, first checkpoint, source commit |

## Training data

No external data. Each run started from random initialization (seed `init:train-A`, `-B`, `-C`) and generated its own games: 1,200 bootstrap games among six heuristic styles (labels: who won), then 4,800 self-play league games (TD(lambda) targets). Boards: Harbor 80 percent, Meridian 20 percent. Seat counts 2 to 6. Total 6,000 games per run, about 35 to 45 minutes each on 7 CPU worker threads. The evaluation seeds (`eval-v1/...`) and tuning seeds (`tune-v1/...`) never appear in training seeds (`train/<seed>/<iteration>/<game>`).

## Intended use

Choosing moves for bots in casual play and as the subject of the strength experiment. Not a general-purpose game evaluator.

## Measured behavior

See [the findings](FINDINGS.md) for the reported evaluation. The experimental room bot loads the packaged L-A weights by default and switches to them with two solvent seats. The [follow-up study](experiments/HEADS_UP_SWITCH.md) measures that policy on fresh seeds. The main evaluation used the original always-learned policy. The run label fixed that selection before evaluation.

## Limitations

- Trained on two boards with the classic layout; other topologies change the encoder size and are rejected at load time.
- The value is a win probability under the training population's play; against very different opponents it can be miscalibrated.
- Decisions also depend on the candidate generator and on the tuned heuristic's suggestion, which is always a candidate; the network is a correction to that default, not a standalone policy.
- Single determinized world per decision: decisions vary with the sampled deck order.

## Integrity

A model's id is the SHA-256 of its architecture and weights; loading refuses mismatches. `make data` checks every committed model against the plan and its training record; the verifier recomputes ids and re-executes sampled games with the committed weights.
