# Onboarding and gameplay iterations

Three measured iterations of the web client. Each was measured with the same scripted first session ([`e2e/first-session.ts`](../../e2e/first-session.ts)) on a desktop viewport (1366 x 860) and a phone viewport (Pixel 7, 412 x 839): a newcomer opens the home page, clicks "Play now" (three bots), and plays through what is visible. It buys what it can afford, passes auctions, pays debts, and performs two focused tasks: send the first offered deed to auction and bid exactly the minimum plus 7, and mortgage then lift a deed. Raw results are in [`data/`](data/), one file per iteration and device.

**What this is and is not.** These are scripted measurements of interface properties (controls visible and explained, steps needed, keyboard path length), not observations of people. No real consenting playtesters were available for this build, so there is no user feedback in this record; the iterations below respond to what the script measured and to the confusion points the brief anticipated (bids and mortgages). New metrics were added to the script as the interface gained the features they measure; a dash means "not measured in that iteration".

## Results

| Metric (desktop) | Iteration 1 | Iteration 2 | Iteration 3 |
|---|---|---|---|
| Disabled controls shown without a reason | 36 of 36 | 0 of 2 | 0 of 1 |
| Auction prompts answered (of all decisions) | 36 of 40 | 2 of 26 | 1 of 25 |
| Focused auction task (decline, bid min + 7) | done, 4 actions | done, 4 actions | done, 4 actions |
| Mortgage and lift task | not reached | done, 4 clicks | done, 4 clicks |
| Key presses from the top of the page to the decision | - | 41 | 2 |
| Focus already on the decision when it appears | - | - | 3 of 4 samples |
| Decisions marked mandatory with no usable control | - | 0 | 0 |
| Board fits the viewport | yes | yes | yes |

| Metric (phone) | Iteration 1 | Iteration 2 | Iteration 3 |
|---|---|---|---|
| Disabled controls shown without a reason | 23 of 23 | 0 of 1 | 0 of 2 |
| Auction prompts answered (of all decisions) | 23 of 30 | 1 of 20 | 2 of 22 |
| Mortgage and lift task | not reached | done, 4 clicks | done, 4 clicks |
| Board fits the viewport | yes | yes | yes |

## Iteration 1: first complete client

Measured on the client as first completed (commit 4261c7e plus the leave button and the "declare the most you can use" shortage option).

Findings:

1. **Bidding wars flood the newcomer with auction prompts.** The rules reopen an auction for everyone after each new bid (ADR 0008). When bots bid against each other, a person who has no interest must press Pass again after every bid: 36 of 40 decisions in the desktop session and 23 of 30 on the phone were repeated passes in a few auctions.
2. **Disabled controls without explanations.** The custom bid button was disabled while its field was empty, and "Propose trade" was disabled during purchases and auctions, both without saying why. Every disabled control the script met (36 on desktop) lacked a reason, against the design rule that each disabled control explains itself.
3. **Mortgaging was hard to reach in the moment.** The newcomer never got to the mortgage task within the session on either device, because most of its time went into auctions; and the purchase and auction panels only offered a button that opened the full deed list.

## Iteration 2

Changes (in [`DecisionPanel.tsx`](../../packages/client/src/ui/DecisionPanel.tsx) and [`GameScreen.tsx`](../../packages/client/src/ui/GameScreen.tsx)):

- **"Pass for the rest of this auction".** A standing instruction: the client answers each new bid with a pass, the same command the player would click, until the auction ends. The rules are unchanged.
- **Every disabled control explains itself**: "Type an amount of at least ..." for the custom bid, "Trades open between turns, not during a purchase, auction or another player's debt" for the trade button.
- **Raise cash in place.** Purchase and auction panels list the deeds that can be mortgaged right now with the cash each gives, when the player is short.
- **Quick bids show the raise**: "Bid 30 (+1)", "Bid 39 (+10)", "Bid 79 (+50)".
- **Phone layout** puts decisions under the board instead of inside its small center, with 44-pixel buttons.
- **A "Your decision" marker** on the panel when the game is waiting on you (also exposed as `data-mandatory` for tests and assistive tools).

Measured effect: unexplained disabled controls went from 36 to 0 (desktop) and 23 to 0 (phone); auction prompts from 36 of 40 decisions to 2 of 26. The mortgage task now completes in 4 clicks. The new keyboard metric exposed the next problem: reaching the decision from the top of the page takes 41 Tab presses, because the 40 board spaces are buttons (they open deed cards) and come first in reading order.

## Iteration 3

Changes:

- **Focus moves to the decision.** When a new mandatory decision appears and the player is not typing or in a dialog, keyboard focus moves to its main button.
- **Skip link** "Skip to your decision" as the first focusable element of the game screen.
- **First-time tips** ([`Coach.tsx`](../../packages/client/src/ui/Coach.tsx)) for purchases, auctions, debts, shortages and trades: one or two sentences on what is mandatory and what the options cost, dismissed once per device. The auction tip states the rule behind finding 1 (a new bid reopens the auction) and the debt tip states when bankruptcy is allowed.

Measured effect: key presses from the top of the page to the decision fell from 41 to 2, and focus was already on the decision in 3 of 4 samples; in the fourth the decision was one Tab press away. An earlier run of the same iteration recorded one decision flagged as mandatory while the script found no matching control; the final run recorded none, so this is noted as intermittent rather than fixed. On the phone the script uses taps only, so the keyboard metrics are not measured there.

## Open problems

- Explanations are counted when a hint or tip is visible; tips disappear after the first time by design, so later decisions rely on headings and reasons.
- The script cannot judge whether wording is understood. The tips' wording is untested with people.
- Real-user sessions remain open. The [facilitator protocol](PLAYTEST.md) uses the same bid and mortgage tasks and records consent, time, and assistance.
