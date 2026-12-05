# Specification

This document states what Deedline does, in terms a test can check. Rule details and their sources are in [`rules/FEATURE_MATRIX.md`](rules/FEATURE_MATRIX.md); data formats and numeric contracts in [`CONTRACTS.md`](CONTRACTS.md).

## Game

- **Profiles.** `classic-2025` follows the pinned 2025 classic instructions ([`rules/EDITION.md`](rules/EDITION.md)). `variant-transfer-fee` adds the earlier 10 percent fee on receiving mortgaged deeds and is labeled as a variant everywhere it appears. No other house rule is implemented.
- **Boards.** `harbor` (original names, classic economy, default) and `meridian` (same layout, different economy, labeled). User boards load through the validated schema ([`rules/BOARD_SCHEMA.md`](rules/BOARD_SCHEMA.md)).
- **Players.** 2 to 6 seats; any mix of humans and bots; local pass-and-play on one device.
- **Ending.** A game ends when one solvent seat remains. Rooms play without a turn limit by default. The arena and optional room setting can cap games; a capped game has no winner and is reported as censored.

## Commands and decisions

The command set and continuation frames are listed at the end of the feature matrix. For every state:

1. `decisionSeats(state)` names the seats the game is waiting on.
2. `validate(ctx, state, seat, action)` returns `null` or a violation code with parameters.
3. `apply()` throws `RuleError` for an invalid command and never changes state in that case.
4. After every applied command, `checkInvariants()` returns no problems (money conservation, building stock, even building, deck permutation, control-flow shape, offer validity).

## Privacy

`observe(state, seat)` is the only view a client or bot receives. It omits the generator state, the order of never-revealed cards, offers the viewer is not a party to and other players' sealed shortage counts. It is identical for every seat across any change to the hidden part of the state (tested). Settled trades are public; open offers are private to their two parties.

## Rooms

- Creating a room returns a secret seat token and an invite code. Invite-only rooms reject joins and views without the code.
- The host can add bots (easy, standard, expert), remove seats, change settings and start. Host role passes to the next connected human if the host leaves.
- Commands carry a client id and the sequence number of the state they were made against. Duplicate ids and stale sequence numbers are rejected without effect.
- A disconnected player can rejoin with the same token from any device. After a 20-second grace period a bot may play the seat if the room allows takeover; a player can also hand their seat to a bot by consent.
- An optional decision timer (default 90 seconds, 0 disables) makes the standard bot's choice, or the safe fallback, for one decision when it expires. Timeouts are a room setting, not a game rule.
- Spectators receive the public projection and no legal actions.
- The journal and the revealed seed are available after the game ends at `/api/replays/<room>`. The seed commitment published at the start must match.
- Emotes are a fixed set of six, rate-limited per seat.

## Bots

- Every bot uses only its seat projection and the legal set.
- An illegal or missing required decision is replaced by a conservative legal command.
- Experimental bots use the tuned policy while three or more seats remain. With two solvent seats, they use the packaged L-A model if it matches the board encoder. An incompatible or missing model falls back to determinized search.
- Standard and expert room bots can reply to a rejected original offer with one cash counteroffer. They keep both asset bundles and test whether the revised cash amount clears their liquidity and valuation thresholds. The frozen version 1 evaluation uses the original policies without this option.

## Client

- One click from the home page to a running game against bots; private rooms with a copyable invite link; join by pasting a link.
- Every disabled control shows the engine's reason. Purchase, auction, debt, shortage, placement and fee decisions each have a dedicated panel that states what is mandatory.
- Trades are built in a two-sided deal builder with a plain-language summary and a confirmation step; incoming offers show what you give and get before accepting.
- Keyboard shortcuts for every routine decision; a reduced-motion mode; strings in a localization catalog.
- Replay viewer that checks the seed commitment and every journal state hash before showing the result. Seeking uses bounded checkpoints.

## Headless and research tooling

- `make simulate`, `make train`, `make arena`, `make acceptance`, `make verify` as described in the [README](../README.md).
- Training saves the optimizer and model state in resumable checkpoints. Verification re-executes sampled games with the frozen models.
- The evaluation plan is frozen in [`EXPERIMENT_PLAN.md`](EXPERIMENT_PLAN.md) and [`../plans/eval-v1.json`](../plans/eval-v1.json).
