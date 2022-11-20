# Rules feature matrix

Every rule of the pinned edition, where it lives in the code, and which tests check it. Eligibility values:

- **classic**: stated by the pinned instructions and implemented as stated.
- **formalization**: the instructions are silent or physical-table specific; Deedline picks a precise digital reading, documented in the linked ADR.
- **automation**: a table convention replaced by automatic behavior in a digital game.
- **variant**: only in a labeled non-default profile.
- **excluded**: deliberately not implemented; listed so its absence is a decision, not an omission.

Paths are relative to the repository root. `E` is `packages/engine/src`, `T` is `packages/engine/test`, `O` is `packages/oracle`.

## Setup and turn order

| ID | Rule | § | Eligibility | Data / implementation | Tests |
|---|---|---|---|---|---|
| R01 | 2 to 6 players | Contents (2-6) | classic | `E/rules.ts` `players` | `T/random-play.test.ts` (2-6 seats) |
| R02 | Each player starts with 1500 | Set it up | classic | `startingCash`; `E/state.ts` `newGame` | `T/property-auction.test.ts`, every cash assertion |
| R03 | 32 houses, 12 hotels, finite | Contents | classic | `stock`; `E/economy.ts` `addLevel` | `T/buildings.test.ts` stock tests; `E/invariants.ts` |
| R04 | Both decks shuffled face down | Set it up 3-4 | classic | `newGame` shuffles fortune then commons | `T/journal-observe.test.ts` projection hides order |
| R05 | Everyone starts on the start space | Set it up 5 | classic | `pos: b.start` | `T/movement-jail.test.ts` |
| R06 | Highest roller starts; play moves left | Who goes first | classic | `E/machine.ts` `rollForOrder` | `T/movement-jail.test.ts` "highest roller" |
| R07 | Tie for highest: tied players re-roll | (silent) | formalization, ADR 0004 | `rollForOrder` tie branch | `T/movement-jail.test.ts` "re-rolls a tie" |
| R08 | The bank is unlimited; money is a ledger | (silent: physical money pack) | formalization, ADR 0003 | `bank.paidOut/received`; `E/economy.ts` `transfer` | `E/invariants.ts` money check; `O/auditor.ts` |

## Moving

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R10 | Roll both dice, move clockwise | On your turn 1-2 | classic | `roll`, `moveForward` | `T/movement-jail.test.ts` |
| R11 | Pass or land on start: collect 200 | GO | classic | `moveForward` salary when `from + steps >= size` | "pays salary when passing", "exactly once when landing" |
| R12 | Doubles: roll again | Did you roll doubles | classic | turn frame returns to `step: 'pre'` | "grants another roll after doubles" |
| R13 | Third doubles in a row: jail at once, no move | Did you roll doubles | classic | `roll` doubles limit branch | "third consecutive doubles without moving" |
| R14 | Turn ends, dice pass left | On your turn 4 | classic | `endTurn`, `startTurn`, `nextLiving` | all turn tests |

## Spaces

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R20 | Unowned deed: buy at the printed price or it is auctioned | Unowned properties | classic | `land` pushes `buy`; `decline` opens auction | `T/property-auction.test.ts` |
| R21 | Rent must be asked for before the next roll | Owned properties | automation, ADR 0005 | rent is charged automatically on landing | `O/auditor.ts` recomputes every rent |
| R22 | Street rent from the deed | Streets | classic | `E/economy.ts` `rentFor` | "house and hotel rents follow the deed" |
| R23 | Full set: unimproved rent doubles | Collect color sets | classic | `fullSetMultiplier` | "street rent doubles on a full set" |
| R24 | Mortgaged deeds earn no rent; full-set rent still applies to the unmortgaged streets | Mortgaging Property | classic | `rentFor` mortgaged check, ownership count ignores mortgage | "also when another street of the set is mortgaged" |
| R25 | Transit rent 25/50/100/200 by count owned, mortgaged ones counted | Railroads, Mortgaging | classic | `rentFor` transit | "transit rent counts every transit" |
| R26 | Utility rent 4x or 10x the dice | Utilities | classic | `rentFor` utility | "utility rent is 4x with one and 10x with both" |
| R27 | Utility rent after card movement uses a fresh roll | Utilities ("roll the dice to determine rent") | formalization, ADR 0004 | `land` rolls when `dice === 0` | "nearest utility when owned rolls fresh dice" |
| R28 | Taxes pay the printed amount to the bank | Income Tax and Luxury Tax | classic | `land` tax | "tax spaces pay the bank" |
| R29 | Free space: nothing happens, no payout | Free Parking | classic | `restSpacePayout: false`; `land` rest | "the rest space pays nothing" |
| R30 | Jail space while not jailed: visiting | Just Visiting | classic | `land` jail | random play |
| R31 | Go-to-jail space: jail, no salary, turn over | Go to Jail | classic | `sendToJail` sets turn to `post` | "landing on the go-to-jail space" |

## Cards

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R40 | Draw the top card, do it, return it to the bottom | Chance and Community Chest | classic | `drawCard` | `T/cards.test.ts` deck mechanics |
| R41 | Jail card is kept until used, traded or sold | (card text) | classic | `drawCard` keeps; `useJailCard` returns to bottom | "a jail card is kept", "a jail card frees" |
| R42 | Advance to a named space, salary when passing start | (card text) | classic | `applyEffect` advanceTo | "advance to a street collects salary" |
| R43 | Advance to nearest transit; pay double fare or may buy | (card text) | classic | `advanceToNearest`, `transitDouble` | "nearest transit when owned", "when unowned" |
| R44 | Advance to nearest utility; roll and pay 10x or may buy | (card text) | classic | `utilityTen` | "nearest utility when owned" |
| R45 | Go back three spaces, resolving the new space (chains) | (card text) | classic | `moveBack` then `opLand` | "go back three spaces chains" |
| R46 | Go to jail card | (card text) | classic | `sendToJail` | "go to jail card" |
| R47 | Receive or pay the bank | (card text) | classic | `receive`, `pay` (debt if short) | "receipts and payments" |
| R48 | Pay each player | (card text) | classic + formalization (order, ADR 0006) | `opPay` queue in turn order | "pay each player settles each opponent in turn order" |
| R49 | Collect from each player | (card text) | classic + formalization (ADR 0006) | `opPay` with debts per payer | "collect from each player", "payer going bankrupt mid-queue" |
| R50 | Repairs per house and hotel | (card text) | classic | `repairs` | "repairs charge per house and per hotel" |
| R51 | A card is back in its deck before follow-up movement resolves | (silent) | formalization, ADR 0007 | `drawCard` returns before `applyEffect` | `E/invariants.ts` deck check after every command |
| R52 | Deck contents: 16 + 16 effects | Contents | classic (effects), original text | `packages/engine/boards/*.json` | `T/board-data.test.ts` inventory |

## Jail

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R60 | Pay 50 at the start of the next turn, then roll and move as normal | How do I get out of Jail 1 | classic | `payJailFine` (only before rolling) | "pay the fine at the start of the turn" |
| R61 | Use a jail card at the start of the turn, return it to its deck | Jail 2 | classic | `useJailCard` | "a jail card frees the player" |
| R62 | Doubles free you; move by that roll; turn ends | Jail 3 | classic | `roll` jail branch | "rolling doubles frees the player" |
| R63 | Up to three attempts; after the third failure pay 50 and move by that roll | Jail 3 | classic | `opJailMove` after the fine | "after the third failed attempt" |
| R64 | Fine you cannot pay opens a debt before the move | (silent) | formalization | `charge` then `opJailMove` | "if the forced fine cannot be paid" |
| R65 | In jail you still collect rent, bid, build, mortgage and trade | Go to Jail | classic | no jail check in management or auction | "a jailed player still collects rent and can bid" |

## Auctions

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R70 | Any player may bid, including the decliner | Don't want to buy it | classic | `decline` uses `livingSeats` | "declining opens an auction for every solvent player" |
| R71 | Bids start at 10 and rise by at least 1 | Don't want to buy it | classic | `nextBidMinimum` | "enforces the opening bid, the increment" |
| R72 | No turn order; ends when nobody will raise | Don't want to buy it | classic + formalization (pass resets on a new bid, ADR 0008) | `settleAuction` | "a new bid reopens the auction" |
| R73 | Highest bidder pays the bank; no bids leaves the deed with the bank | Don't want to buy it | classic | `closeAuction` | "no bids leaves the deed with the bank" |
| R74 | Bids are limited to cash on hand; bidders may raise cash during the auction but not spend | (silent) | formalization, ADR 0008 | `bidsLimitedToCash`, `managementMode` 'raise' | "a bidder may mortgage during the auction" |
| R75 | Bidders who cannot reach the next bid even after liquidating pass automatically | (silent) | formalization, ADR 0008 | `settleAuction` | "players who cannot reach the next bid" |
| R76 | Bank bankruptcy: every returned deed is auctioned, in board order | Do you owe the Bank | classic + formalization (order) | `opAuctionQueue` | "bank bankruptcy cancels mortgages and auctions" |

## Buildings

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R80 | Build once you own the whole set, at any time | Building Houses | classic + formalization of "any time" (ADR 0009) | `managementMode` 'full' for every seat on a turn frame | "builds evenly and works outside the owner turn" |
| R81 | Build evenly; at most 4 houses | Building Houses | classic | `checkBuild` | `T/buildings.test.ts` |
| R82 | Hotel after 4 houses on every street; pay; return 4 houses | Building Hotels | classic | `addLevel` | "a hotel needs four houses on every street" |
| R83 | No building on a set with a mortgaged street | Building Hotels | classic | `checkBuild` | "requires the whole set and no mortgage" |
| R84 | No buildings left: cannot buy until some are sold back | No buildings left | classic | `houseStockEmpty`, `hotelStockEmpty` | "cannot build a house/hotel when the bank has none" |
| R85 | Multiple players want the last buildings: auction from 10, payment to the bank | Not enough buildings | classic + formalization of demand (ADR 0010) | `shortageContested`, `shortage`, `opShortageSale` | "building shortage" tests |
| R86 | Buildings cannot be sold or swapped to another player | No buildings left | classic | trades reject built sets | "streets with buildings anywhere in their set cannot be traded" |
| R87 | Sell houses evenly for half cost | Selling Buildings | classic | `checkSell`, `removeLevel` | "sells evenly for half price" |
| R88 | Sell hotels for half cost and exchange for 4 houses | Selling Buildings | classic | `removeLevel` | same |
| R89 | Hotel exchange when the bank lacks 4 houses: sell the set down to a level the stock allows | (silent) | formalization, ADR 0011 | `checkSellGroup`, `applySellGroup` | "with limited houses, a hotel cannot be exchanged one level" |

## Mortgages

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R90 | Mortgage after selling all buildings in the set; collect the mortgage value | Mortgaging Property | classic | `checkMortgage` | "a street cannot be mortgaged while any street in its set has buildings" |
| R91 | Lift by paying the printed unmortgage cost | Mortgaging Property | classic | `checkUnmortgage` | "lifting costs the printed unmortgage cost" |
| R92 | Mortgaged deeds can be traded; new owner may lift now or later at the same cost | Deals and trades | classic | `settleOffer` keeps mortgage | "changes hands without a fee in the classic profile" |
| R93 | Earlier printings: 10% fee when keeping a received mortgage | (earlier printings) | variant | `variant-transfer-fee`, `transferFee` frame | "variant profile: the new owner of a mortgaged deed pays 10%" |

## Trades

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R100 | Trade deeds and jail cards for cash, deeds and cards at any time | Deals and trades | classic + formalization of windows (ADR 0009) | `propose`, `respond` | "settles a multi-part offer" |
| R101 | No loans; a trade must move at least one deed or card | Deals and trades; House rules | classic | `checkOfferShape` `offerEmpty` | "rejects cash-only transfers" |
| R102 | Sell all buildings on a set before trading its streets | Deals and trades | classic | `checkSideAssets` | "streets with buildings anywhere in their set" |
| R103 | Explicit consent of the recipient | Deals and trades | classic | `respond` by `to` only | "offerNotYours" |
| R104 | An offer whose named assets changed is void | (silent) | formalization, ADR 0012 | `voidStaleOffers` | "voids an offer as stale" |
| R105 | Counter-offers replace the original | (silent) | formalization | `propose` with `counterTo` | "a counter-offer closes the original" |
| R106 | Offers expire after two turn starts; proposal and open-offer limits | (silent) | formalization (safety limits) | `startTurn`, `validatePropose` | "offers expire" |
| R107 | No rent immunity or future-payment deals | House rules | excluded | trade sides have no such fields | n/a |

## Debt and bankruptcy

| ID | Rule | § | Eligibility | Implementation | Tests |
|---|---|---|---|---|---|
| R110 | Owing more than your cash: raise money by selling and mortgaging | Try to raise money | classic | `debt` frame, `managementMode` 'raise' | "refuses bankruptcy while the debt can still be raised" |
| R111 | Bankrupt only if liquidation cannot cover the debt | Try to raise money | classic + formalization (strict test, ADR 0006) | `validate` 'bankrupt' | same |
| R112 | During a debt, deals with the debtor may only bring cash in | (silent) | formalization (anti asset-stripping) | `validatePropose` debt branch | "during a debt, deals with the debtor" |
| R113 | Owing a player: all deeds (mortgaged), jail cards and cash go to the creditor | Do you owe another player | classic | `declareBankruptcy` toPlayer | "transfers everything after liquidation" |
| R114 | Owing the bank: deeds return unmortgaged and are auctioned; jail cards to deck bottoms | Do you owe the Bank | classic | `declareBankruptcy` bank | "bank bankruptcy cancels mortgages" |
| R115 | Pending obligations naming a bankrupt seat are cancelled | (silent) | formalization, ADR 0006 | `cancelFor` | "a payer going bankrupt mid-queue" |
| R116 | Chained obligations: a creditor may itself go bankrupt settling fees | (variant mechanics) | variant | `transferFee` then `charge` | "chained obligations under the transfer-fee variant" |
| R117 | Last solvent player wins | How to win | classic | `finish` | "last solvent seat wins" |

## Not part of classic play

| ID | Feature | Eligibility | Note |
|---|---|---|---|
| X01 | Cash on the free space | excluded (house rule) | The sheet lists it as a house rule that lengthens games |
| X02 | Skipping auctions | excluded (house rule) | Auctions are mandatory |
| X03 | Loans between players | excluded (house rule) | Cash-only trades are rejected |
| X04 | Speed die, timed endings, teams | excluded | Not specified for this project |
| X05 | Turn cap | engine safety option, default off in rooms | Capped games are reported as censored, never as wins |
| X06 | Resignation | room administration | Treated as bankruptcy to the bank, or to the current creditor during a debt |

## Command and continuation inventory

Commands (`Action` in `E/types.ts`): `rollOrder`, `roll`, `payJailFine`, `useJailCard`, `buy`, `decline`, `bid`, `pass`, `build`, `sell`, `sellGroup`, `mortgage`, `unmortgage`, `propose`, `respond`, `cancelOffer`, `declare`, `place`, `feeChoice`, `payDebt`, `bankrupt`, `endTurn`, `resign`.

Decision frames: `orderRoll`, `turn`, `buy`, `auction`, `debt`, `shortage`, `place`, `transferFee`. Operation frames: `opLand`, `opPay`, `opAuctionQueue`, `opShortageSale`, `opJailMove`, `opEndTurn`.

Every command is validated by `E/legal.ts` and independently by `O/src/legality.ts`; `O/test/differential.test.ts` compares both on more than 100,000 commands per run.
