# Pinned edition

Deedline's default rule profile `classic-2025` follows one specific printing of the classic property-trading game instructions.

| Field | Value |
|---|---|
| Publisher item | G0009 (classic game with storage tray and larger tokens) |
| Instruction sheet | PN00094207_e, copyright 1935, 2025 |
| Download | listed in [`sources/SOURCES.json`](../../sources/SOURCES.json), id `hasbro-classic-g0009-2025` |
| SHA-256 | `91e4e4548cda68d1d58b4f813605c3821dc75a5e3e679502d4fded6039fb5ca5` |
| Size | 18,187,775 bytes, 2 pages |
| Retrieved | 2026-12-03 |

The PDF is not redistributed. `tools/fetch-sources.sh` downloads it into the ignored `sources/cache/` and checks the hash.

## Section names used in references

The instructions are organized under headings. Code comments and the [feature matrix](FEATURE_MATRIX.md) cite them with `§`:

- § Contents, § Set it up, § How to win, § Who goes first, § On your turn, § Did you roll doubles
- § The board spaces: Properties (Unowned properties, Owned properties, Streets, Railroads, Utilities, Collect color sets), Action spaces (GO, Go to Jail, Chance and Community Chest, Income Tax and Luxury Tax, Free Parking, Just Visiting)
- § How do I get out of Jail
- § Buildings: Building Houses, Building Hotels, Not enough buildings, No buildings left, Selling Buildings, Mortgaging Property
- § Help! I can't pay: Try to raise money, Do you owe another player, Do you owe the Bank
- § Deals and trades
- § House rules could be making your game longer (the sheet's own list of non-standard rules)

## What changed relative to earlier printings

Reading this printing against the widely documented 2008 rules turned up three differences that matter to an implementation:

1. **No fee on receiving a mortgaged property.** The new owner "may immediately repay the mortgage or do so on a later turn" by paying the printed unmortgage cost. Earlier printings charged 10 percent interest at the moment of transfer. Deedline implements the 2025 rule in `classic-2025` and the earlier rule as the labeled profile `variant-transfer-fee`.
2. **Auctions have a fixed opening bid of 10 and a minimum raise of 1**, with no turn order. Earlier text said bidding "may start at any price".
3. **Building shortages are auctioned with the same opening bid of 10**, and the payment goes to the bank.

One light-blue street is renamed in this printing's example deeds. Deedline uses its own street names, so the rename has no effect here.

## What the sheet does not specify

The sheet leaves several mechanics open. Each is resolved by a documented formalization rather than a hidden default; see the "formalization" rows in the feature matrix and ADR 0004. The main ones:

- Tie-breaking when two players roll the same highest total for first turn.
- The order of a multi-recipient payment and what happens when the payer goes bankrupt partway through.
- How "multiple players want the last house" is detected in a digital game.
- Whether utility rent after card movement uses a fresh roll.
- Deck contents. The sheet lists 16 cards per deck but not their effects. The effect inventory was taken from a secondary listing (see `card-inventory-secondary` in the sources manifest) of the 2008 Chance deck and the 2021 Community Chest deck. The 2021 community deck has the same multiset of effects as the 2008 deck; only the flavor text changed. The physical cards of the 2025 printing were not inspected, which is recorded as a limitation.

## Deed values

The sheet prints four example deeds (two with full rent tables). Those values are tested literally in `packages/engine/test/board-data.test.ts`. The rest of the classic economy (prices, rents, building costs, tax amounts) comes from the classic US board and is applied to Deedline's original street names. Mortgage values are half the price and unmortgage costs are the mortgage value plus 10 percent rounded up, which the tests also check.
