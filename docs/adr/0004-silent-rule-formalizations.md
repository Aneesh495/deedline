# ADR 0004: Precise readings for rules the instructions leave open

Status: accepted

## Context

A table resolves gaps by conversation. A digital rules engine must pick one behavior and apply it every time, and must not pass a house rule off as the default.

## Decisions

1. **Ties for the first turn.** If two or more seats share the highest opening roll, only the tied seats roll again, repeatedly, until one is highest (`rollForOrder`). Turn order then runs in seat order from that seat, which is "to the left" around the table.
2. **Utility rent after card movement.** The instructions say utility rent is the dice roll times 4 or 10. When a card moves a player onto an owned utility there was no movement roll, so the lander rolls fresh dice for the rent (`land()` when `dice === 0`). The nearest-utility card always uses the 10x multiplier with a fresh roll.
3. **A forced fine that cannot be paid.** After the third failed doubles attempt the player owes the fine before moving. If cash is short, a debt opens first; the move is a pending `opJailMove` frame that runs after the debt is settled, or is cancelled if the player goes bankrupt.
4. **Deck contents.** The printed sheet lists 16 cards per deck but not their effects; the effect inventory comes from the classic decks (see `docs/rules/EDITION.md`), with all card text newly written.

## Consequences

Each reading is a row marked "formalization" in the feature matrix with a test. Changing any of them would be a new rule profile version, not an edit to `classic-2025`.
