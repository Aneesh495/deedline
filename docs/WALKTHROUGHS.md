# Source walkthroughs

Four complete execution paths, each traced through the code that runs it. Line references are to function names so they stay valid as files change.

## 1. A roll that ends in a bank-bankruptcy auction

Setting: seat 1 has 10 in cash, one unmortgaged street and one mortgaged street, and rolls onto the 200 levy. This is the scenario in `property-auction.test.ts` ("bank bankruptcy cancels mortgages and auctions every returned deed").

1. The client (or a bot) sends `{t:'roll'}`. `apply()` in [`machine.ts`](../packages/engine/src/machine.ts) calls `validate()` in [`legal.ts`](../packages/engine/src/legal.ts): top frame is `turn`, step `pre`, seat is active, so it is legal.
2. `execute()` dispatches to `roll()`. Two dice come from `rollDie(s.rng)` ([`rng.ts`](../packages/engine/src/rng.ts)). No doubles, so the turn frame moves to `post`; `moveForward()` updates the position (salary only on wrapping) and pushes `opLand`.
3. `run()` pops `opLand` and calls `land()`. The space is a tax: `charge(seat, BANK, 200)`. Cash 10 is short, so a `debt` frame is pushed with a `debt` event.
4. The scheduler stops: `debt` is a decision frame. The projection now shows the debt panel to seat 1 ([`DecisionPanel.tsx`](../packages/client/src/ui/DecisionPanel.tsx) `DebtPanel`), with the liquidation maximum (10 + 30 mortgage value = 40).
5. Seat 1 sends `{t:'bankrupt'}`. `validate()` checks `cash < amount` and `liquidationValue() < amount` ([`economy.ts`](../packages/engine/src/economy.ts)); both hold.
6. `declareBankruptcy(seat, BANK)`: there are no buildings; creditor is the bank, so the 10 in cash goes to the bank, both deeds return to the bank unmortgaged, jail cards would go to deck bottoms, the seat is marked bankrupt, its offers are voided, pending frames naming it are cancelled by `cancelFor()`, the turn frame is removed (it was the active seat), and `opAuctionQueue` is pushed with the returned deeds in board order.
7. `run()` pops `opAuctionQueue`, re-pushes the remainder and starts an `auction` for the first deed with every solvent seat as a bidder. `settleAuction()` auto-passes anyone who could not reach 10 even by liquidating; others must bid or pass.
8. When the last auction closes, the stack is empty, so `run()` calls `startTurn()` for the next living seat. `voidStaleOffers()` runs after the command. Invariants (`invariants.ts`) hold: money conserved, deeds owned by living seats or the bank, decks complete.

## 2. A human bid from browser to every screen

1. In the auction panel the bid button is rendered by `ActButton`, which first calls `whyNot()` ([`explain.ts`](../packages/client/src/game/explain.ts)). That builds an observation-consistent state with `determinize()` and asks the engine's `validate()`; a bid above cash shows "You only have ... Mortgage or sell to bid more."
2. Clicking sends `{t:'cmd', id, seq, action:{t:'bid', amount}}` through `RemoteSource.send()` ([`remote.ts`](../packages/client/src/game/remote.ts)), with the `seq` of the state on screen.
3. The server's WebSocket handler parses with `parseClientMessage()` ([`protocol`](../packages/protocol/src/index.ts)), applies the per-connection token bucket, and hands the message to `Room.handle()` → `Room.command()` ([`room.ts`](../packages/server/src/room.ts)).
4. `command()` rejects a reused id (`duplicate`) or a `seq` that is not the current one (`stale`), then validates and calls `commit()`.
5. `commit()` applies the command, appends `{n, seat, a, h}` to `journal.jsonl` ([`store.ts`](../packages/server/src/store.ts)), writes a snapshot every 200 commands, notifies bots with `eventsFor()`, and sends every connection `observe(state, viewer)`, its legal set and its filtered events. It then calls `schedule()`, which arms a bot step if a bot must answer the new high bid.
6. Each browser's `RemoteSource` updates its view; `GameScreen` plays the gavel or coin sound, the log line comes from `describe()`, and the auction panel shows the new high bid.

## 3. Training iteration with resume (an interruption path)

1. `make train PROFILE=full` runs [`tools/train-all.sh`](../tools/train-all.sh), which calls `cli.ts train` for runs A, B and C, adding `--resume` when `latest.json` exists.
2. `train()` ([`train.ts`](../packages/arena/src/train.ts)) on resume loads the model, optimizer moments, both RNG states, the replay buffer and the checkpoint list from `latest.json`, all written atomically by `atomicWrite()`.
3. Each iteration builds 48 `GameSpec`s with `makeSpec()` using the seeded league generator, registers the current model with the worker pool ([`pool.ts`](../packages/arena/src/pool.ts)), and runs the games. `executeGame()` ([`run.ts`](../packages/arena/src/run.ts)) returns records and sample blocks; buffers are transferred, not copied.
4. Results are processed in task-index order, so completion order cannot change the buffer. TD(lambda) targets are formed backward from the winner; capped games contribute nothing.
5. 40 Adam steps run on minibatches drawn with the seeded batch generator; a non-finite loss aborts the run with an error rather than writing a corrupt model.
6. Every 10 iterations a checkpoint is written. If the process is killed at any point, rerunning continues from the last checkpoint and produces the same final model id as an uninterrupted run (tested in `arena.test.ts`). The verifier re-runs the first 10 iterations of each recorded run and compares the checkpoint id.

## 4. Server restart in the middle of a game (a recovery path)

1. The process dies. Each command already acknowledged is a complete line in `journal.jsonl`; a write torn by the crash is the last line and is discarded by `RoomStore.load()`.
2. On start, [`main.ts`](../packages/server/src/main.ts) calls `restoreAll()`. For each room, `Room.restoreFrom()` reads the meta, secret and journal, then either `restore()`s from the latest snapshot plus the journal tail or replays the whole journal with `replayJournal()` ([`journal.ts`](../packages/engine/src/journal.ts)). Every entry's recorded state hash is checked; a mismatch raises a `ReplayError` and the room is listed as failed to restore instead of loading a different game.
3. Bots are rebuilt, the scheduler is armed, and connected clients (which have been reconnecting with backoff using their stored tokens) get a `welcome` and the full projection on reconnect.
4. If a player does not come back within the grace period and the room allows takeover, a bot plays the seat until they return. This path is exercised by `server.test.ts` ("restores a game in progress after a server restart") and by `tools/stress.ts`, which kills the server with SIGKILL halfway through a session.
