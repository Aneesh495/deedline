# Build status

This file records what exists, what is tested and what is still missing. Status words: `missing`, `implemented` (code exists, not yet independently tested), `verified` (independent test or campaign evidence exists), `blocked` (cannot run with available resources).

## Current phase

Phase 1: repository, scope, dependency policy and pinned rules source.

## Gates

| Gate | Topic | Status |
|---|---|---|
| G01 | Pinned edition, rights, rules-to-test inventory | missing |
| G02 | Movement, salary, doubles, jail, card interactions | missing |
| G03 | Purchase, rent, tax, card effect families | missing |
| G04 | Auctions including shortage and bankruptcy auctions | missing |
| G05 | Buildings, scarcity, even rules, hotels, debt | missing |
| G06 | Mortgages, trades, consent, stale and duplicate commands | missing |
| G07 | Money, property and stock conservation | missing |
| G08 | Full matches from setup to last solvent player | missing |
| G09 | Privacy, replay, invitations, mixed rooms, reconnect, spectators | missing |
| G10 | Learned policies, budgets, hidden-future invariance | missing |
| G11 | Grouped strength trials and audited completion | missing |
| G12 | Auction and trade ablations, collapse and stall tests | missing |
| G13 | Quick entry on mobile and desktop | missing |
| G14 | Three onboarding iterations with usability evidence | missing |
| G15 | Long-session, reconnect and chaos on a live server | missing |
| G16 | Verifier rejects forged and inconsistent evidence | missing |

## Make targets

All targets except `bootstrap`, `build` and `test` exit with status 2 until implemented.

## Next action

Implement engine foundations: identifiers, money units, seeded random generator, board and rule profile data, card definitions and state invariants.
