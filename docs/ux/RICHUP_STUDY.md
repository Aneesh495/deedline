# Interaction study: Richup.io

Studied on 2026-12-03 from the public landing page and product guide (hashes recorded in [`sources/SOURCES.json`](../../sources/SOURCES.json)). Nothing from the site (code, layout, art, text, board) is reused. These notes record the interaction ideas that informed Deedline's own design.

## Observations

- **Entry in one step.** The landing page leads with two actions: play in a public room, or create a private game. There is no account step before playing.
- **Rules in five sentences.** The page explains the whole loop in a few short lines: starting money, roll and move, doubles roll again, buy and charge rent, build on full sets.
- **Desktop first.** The page warns that the game is better on desktop. Phones are a secondary target.

## What Deedline does differently and why

| Idea | Deedline's version |
|---|---|
| One-click start | "Play now" creates an invite-only room with three bots and starts immediately; private rooms are one more click and produce a copyable invite link |
| Short rules summary | Five lines on the home page and in the in-game help; every disabled control explains itself instead of relying on prior knowledge |
| Desktop first | The board scales to the viewport and the layout stacks on phones; phone sessions are measured in the first-session tasks |
| Public rooms | Rooms are invite-only by default; open rooms exist but are not the default, to keep play among people who know each other |
| Auction and mortgage clarity | Dedicated panels state what is mandatory, the minimum bid, the bidder's cash and the debt shortfall, with suggested steps |

The measured effect of these choices, and the changes made between iterations, are in [`ITERATIONS.md`](ITERATIONS.md).
