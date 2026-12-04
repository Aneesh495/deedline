# Data and numeric contracts

## Units and identifiers

| Quantity | Representation | Contract |
|---|---|---|
| Money | JavaScript number holding a safe integer | Never negative for a player; every transfer is a positive integer (`transfer()` rejects anything else) |
| Seat | integer index into `players`, fixed for the game | `-1` means the bank wherever a party can be the bank |
| Space | integer index into `board.spaces`, clockwise from the start space at 0 | |
| Level | 0 unimproved, 1-4 houses, 5 hotel | Non-streets are always 0 |
| Card id | 1-16 characters `[A-Za-z0-9_-]`, unique across both decks | |
| Offer id | positive integer, increasing per game | Public counter (`nextOfferId`); contents private |
| State sequence | `GameState.seq`, +1 per accepted command | Commands name the sequence they were made against |
| Time | Server wall clock milliseconds, only for room timers | Never part of game state; games are independent of time |

## Randomness

xoshiro128** over four 32-bit words held in `GameState.rng`. Dice use rejection sampling (`nextInt`) so each face has probability exactly 1/6 under an ideal generator. Deck shuffles are Fisher-Yates. Seeds are strings hashed by `seedFromString`. Agents use separate generators derived from `(game seed, seat, agent id)`; no agent can advance the game's generator.

## Hashes

| Name | Function | Use |
|---|---|---|
| State hash | 64-bit FNV-1a over canonical JSON (sorted keys) | Journal entries, replay divergence detection, campaign records |
| Board hash | same, over the board JSON | Journal header; replays refuse a different board |
| Seed commitment | SHA-256 of `"deedline-seed/1\n" + seed + "\n" + salt` | Published at start, verified after reveal |
| Model id | SHA-256 of canonical architecture JSON + raw float32 parameter bytes | Plans, campaigns, server logs, verifier |
| File hashes | SHA-256 | Manifests, source inputs, pinned rules PDF |

## Serialized formats

All formats carry a `schema` field; readers reject unknown schemas.

| Schema | Producer | Notes |
|---|---|---|
| `deedline.board/1` | board JSON | [`rules/BOARD_SCHEMA.md`](rules/BOARD_SCHEMA.md) |
| `deedline.rules/1` | `rules.ts` | Versioned rule profile |
| `deedline.state/1` | engine | Canonical state; snapshots wrap it with a hash (`deedline.snapshot/1`), limit 4 MB, `migrateState` is the one place upgrades happen |
| `deedline.journal/1` | server | Header (rules, board id/version/hash, seats, options, commitment) and entries `{n, seat, a, h}` |
| `deedline.obs/1` | `observe()` | The seat projection |
| `deedline.model/1` | `nn` | Spec, metadata (encoder version, run, iteration), base64 float32 tensors |
| `deedline.gamerecord/1` | harness | Per-game outcome, counts, per-seat statistics, command list when recorded |
| `deedline.plan/1` | `tools/make-plan.mjs` | Matchups, model ids, frozen endpoints, probe rule |
| `deedline.campaign/1` | arena | Requested and completed counts, failures, per-matchup gzip files with SHA-256 |
| `deedline.manifest/1`, `deedline.source/1`, `deedline.acceptance/1`, `deedline.verify/1` | acceptance and verifier | [`ARTIFACTS.md`](ARTIFACTS.md) |

## Wire protocol

`packages/protocol` validates every inbound message: maximum 16 KiB, JSON object with a known `t`, exact field types, at most 28 deeds and 4 cards per trade side, integer bids and counts. Server messages are `welcome`, `room`, `state` (projection, filtered events, legal set, timer), `ack`, `reject` (code and parameters), `emote`, `over`, `pong`, `error`.

## Numeric precision in learning

Weights and activations are stored as float32; dot products accumulate in float64 inside a sample. Gradients are summed per batch and the loss is scaled by 1/batch. Adam uses decoupled weight decay 1e-5 and global gradient-norm clipping at 5. Non-finite losses or gradient norms abort training. Encoded features are scaled by the starting cash and clipped to small ranges so boards with different economies share a scale.

## Bounds

| Bound | Value | Where |
|---|---|---|
| Scheduler steps per command | 100,000 | `machine.ts` |
| Management commands per seat per turn | 200 | `GameOptions.managementCap` |
| Trade proposals per seat per turn | 6 | `GameOptions.proposalCap` |
| Open offers per game | 8 | `GameOptions.maxOpenOffers` |
| Offer lifetime | 2 turn starts | `GameOptions.offerTtlTurns` |
| WebSocket message | 16 KiB, 30 per second sustained, burst 60 | server |
| HTTP requests | 20 per second per address, burst 60; 20 room creations per minute | server |
| Rooms per server | 500 (`MAX_ROOMS`) | server |
| Event log in the client | 400 entries | client |
| Replay command list | 500,000 commands | verifier |
| Gzip expansion | 1 GiB | verifier |
