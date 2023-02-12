# Deedline findings

## Training

The three committed training logs record 6,000 games per seed. Each seed ran 1,200 bootstrap games and 4,800 self-play games. The logs record loss, gradient norm, parameter change, and capped games for each iteration. The [model card](MODEL_CARD.md) links the exact models and training artifacts.

## Evaluation

The first 172-game diagnostic completed 154 games with zero worker errors. In that small sample, the learned policies won two of 24 four-seat games against tuned heuristics. The frozen [evaluation protocol](EXPERIMENT_PLAN.md) declares 11,240 attempts and treats every capped game as an attempt without a winner. Full evaluation results are pending verification.

## First-session behavior

The three [scripted UX iterations](ux/ITERATIONS.md) found fewer repeated auction prompts, clearer reasons for disabled controls, and fewer key presses to reach a mandatory action. The script also exercised a custom bid and a mortgage followed by redemption. These measurements describe the browser session and its controls. Human playtest evidence remains open.
