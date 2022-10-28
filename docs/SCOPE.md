# Deedline scope and product boundaries

Deedline is a browser and headless implementation of the classic property-trading board game rules, played on an original board with original names, art, card text and sound. This file states what the project is, what it deliberately is not, and how rules sources are used.

## What Deedline is

- A rules engine written in TypeScript (`packages/engine`) that implements the classic edition rules pinned in [`docs/rules/EDITION.md`](rules/EDITION.md). The engine owns canonical game state, the bank ledger, the building stock, the card decks and the decision continuations. The server, the browser client and the headless arena all run the same engine code.
- Private play-money rooms created in one step, joined by invite link or code, with any mix of human and bot seats, plus local pass-and-play on one device.
- Bots ranging from a uniform random baseline through tuned hand-written economic heuristics to agents whose value function is trained from scratch by self-play inside this repository.
- Deterministic replay: every game is a seed plus an ordered list of commands, and any game can be rebuilt and checked from that record.

## What Deedline is not

- Not affiliated with, endorsed by or sponsored by Hasbro. MONOPOLY and the names of its spaces, cards and characters are trademarks of Hasbro. The product interface does not use them. Documentation refers to "the classic edition" and cites the publisher's instructions as the rules source.
- Not a copy of any existing site. Richup.io was studied for its quick room creation and readable turn flow only. No layout, asset, board, text or code from it is used. The study notes live in [`docs/ux/RICHUP_STUDY.md`](ux/RICHUP_STUDY.md).
- No real money, no purchasable currency, no wagering, no loot mechanics. All money in the game is play money with no outside value.
- No hidden assistance. Bots receive the same seat observation a human in that seat would receive, through the same projection code, and cannot read deck order, the random number generator state or other players' private offers.
- No external bots or remote model APIs. Every bot is implemented in this repository.

## Rules sources and rights

| Source | Use | Redistributed |
|---|---|---|
| Publisher instructions, classic edition G0009 (2025 print) | Rules text read and paraphrased; mechanics implemented; section references in the feature matrix | No. Pinned by URL and SHA-256 only |
| Classic US board economy (prices, rents, building costs, mortgage values, taxes) | Numeric game mechanics applied to original space names | Numbers only, as game mechanics |
| Card effect inventory of the classic decks | Effect semantics only; every card text is newly written | No original card text |
| Richup.io landing page and product guide | Interaction study notes | No |

Numeric values and rule mechanisms are treated as game mechanics. Names, card wording, board art, color palette, icons, tokens and sounds are original to this project. Users can load their own board configuration through the documented schema in [`docs/rules/BOARD_SCHEMA.md`](rules/BOARD_SCHEMA.md). Any branded content a user loads that way stays on their machine and is not part of this repository.

## Edition variants and house rules

The default profile is the pinned classic edition. Variants are separate, labeled profiles that must be selected explicitly. A variant never replaces the classic profile in tests, evaluation or the default room settings. Popular house rules that the publisher's instructions call out as non-standard (cash on the free space, skipping auctions, loans between players, rent immunity deals) are not implemented as defaults.
