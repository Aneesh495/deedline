# Deedline findings

## Training

| Model | Attempts | Capped | Errored | Parameter updates |
|---|---:|---:|---:|---:|
| L-A | 6,000 | 1,619 | 0 | 125/125 |
| L-B | 6,000 | 1,834 | 0 | 125/125 |
| L-C | 6,000 | 1,462 | 0 | 125/125 |

Each seed ran 1,200 bootstrap games and 4,800 self-play games. All 18,000 recorded game seeds are distinct. The [training logs](../models/training/) record the loss, gradient norm, parameter change, seed list, and cap accounting for every iteration. The [model card](MODEL_CARD.md) identifies the weights.

The cap excludes stalled tables from training targets. That exclusion affects 24.4% to 30.6% of attempts across the three runs. The resulting value estimates are learned from games with a terminal outcome inside 150 rounds. Held-out win rates and caps therefore matter more than the training loss when comparing the bots.

## Frozen evaluation

Run `resume-20261204` used executable commit `7f124fed8194602c049bc2545d6ad1d7c62a9519` and the [version 1 evaluation plan](EXPERIMENT_PLAN.md). It produced 11,240 scheduled records with zero worker errors. Of those, 9,936 games finished and 1,304 hit the cap. The run fell 64 completed games short of the 10,000-game gate. The [campaign summary](results/eval-v1-summary.json) records every matchup and the raw records are included in the release evidence.

| Trial | Wins / attempts | Rate | 95% cluster interval | Outcome |
|---|---:|---:|---:|---|
| Learned vs. tuned, four seats | 230 / 2,400 | 9.6% | 8.5–10.7% | Missed H1 |
| Learned vs. tuned, heads-up | 683 / 1,200 | 56.9% | 54.4–59.4% | Cleared the H2 threshold |
| Search vs. tuned, four seats | 34 / 240 | 14.2% | 10.0–18.8% | Missed H3 |
| Tuned self-play calibration | 140 / 600 | 23.3% | 22.3–24.2% | Missed the frozen 25% check |

The calibration group had 40 capped attempts. The candidate won exactly 25% of the 560 finished games. The frozen calibration endpoint counts capped games in the denominator, so its result remains a failure. The conditional rate explains the difference and does not replace the frozen result.

### Negotiation and stalls

The four-seat learned-only league capped 184 of 400 games and accepted zero trades. Tuned self-play capped 40 of 600 and averaged 1.98 trades per game. The league exceeds the preregistered stall limit and meets the trade-collapse condition. It produced no trades for an in-league coalition estimate.

Without trading, the tuned candidate won 8.8% of attempts against three tuned opponents and the table cap rate rose to 22.2%. The ordinary tuned control averaged 23.3% wins and capped 6.7%. The normal L-A candidate won 10.3%, compared with 6.2% for L-A with trading disabled. The ablations document how each policy affects these specific fields. In completed four-seat learned-versus-tuned games with a settled trade, 36.1% of trading seats won, compared with 5.8% of seats that did not trade. At a given table, cash and deed position can affect both participation and winning, so this is an observational association.

### Liquidity, sets, and recovery

Across completed games, the seat recorded as first to complete a color set won 56.2% of the time. The median earliest completion was turn 50. The median seat-level cash low was 17 for winners and 14 for other seats. The earliest set is a descriptive indicator. Access to that set may itself reflect stronger buying or greater liquidity.

At the handicap table, seats starting with 250 less cash won 213 of 400 attempts. The single seat starting with 500 more won 156. The remaining 31 capped. A lower-cash seat could still win, while the richer seat won a larger share than one poor seat on average.

## First-session behavior

The three [scripted UX iterations](ux/ITERATIONS.md) found fewer repeated auction prompts, clearer reasons for disabled controls, and fewer key presses to reach a mandatory action. The script also exercised a custom bid and a mortgage followed by redemption. These measurements describe the browser session and its controls. Human playtest evidence remains open.

## What deed bidding contributed

The [auction ablation](experiments/AUCTION_ABLATION.md) kept the tuned bot's other decisions in place and removed its ability to bid for deeds. The control won 137 of 600 attempts (22.8%). The ablated bot won 118 of 600 (19.7%). The difference was **3.2 percentage points**, with a 95% cluster-bootstrap interval from 0.7 to 5.5. The lower bound fell below the preregistered two-point margin. Building auctions remained eligible in both arms.

The two arms produced 1,090 completed matches, 110 capped games, and zero errors. The report checks all scheduled games and 24 replays covering 32,767 commands. The [raw outcome summary](results/auction-ablation-v1.json) identifies the source commit and plan hash.

## Patch follow-up

The [raw-record audit](results/headless-audit.json) checked 14,360 scheduled games from three published plans. It found 12,776 completed games, 1,584 caps, and no duplicated game IDs or cross-plan seed clusters. The check matched the plans to their executable commits and re-executed 596 journal samples. This meets the engineering workload minimum across the declared configurations. The frozen `eval-v1` result remains 9,936 completed games.

The [fresh-seed trial](experiments/HEADS_UP_SWITCH.md) recorded 1,920 games with zero worker errors. All 160 identical-policy control seeds had the same status, winner seat and turn count in each of their four rotations. The candidate won 151 of 604 completed control games, exactly 25%. The other 36 attempts capped. This passes the follow-up rotation check. The original attempted-game calibration result remains on record.

| Four-seat policy | Wins / attempts | Rate | 95% cluster interval | Capped |
|---|---:|---:|---:|---:|
| Tuned control | 151 / 640 | 23.6% | 22.7–24.4% | 36 |
| Tuned until heads-up, then L-A | 150 / 640 | 23.4% | 21.9–24.8% | 44 |
| L-A from the start | 58 / 640 | 9.1% | 7.0–11.3% | 90 |

The switch improved the four-seat result for this model and missed the 28% practical threshold. The [trial report](results/heads-up-switch-v1.json) records the exact source and plan digest. The preview uses the switch for its experimental room bot.
