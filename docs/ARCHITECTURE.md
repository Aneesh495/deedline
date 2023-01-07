# Architecture

Deedline is a monorepo of TypeScript packages that share one rules engine. Every place that needs the rules (the room server, the browser, the arena, the trainer, the verifier) imports the same `@deedline/engine` code, so there is exactly one definition of legal play.

![Architecture](diagrams/architecture.svg)

Source: [`diagrams/architecture.dot`](diagrams/architecture.dot). Context and deployment: [system context](diagrams/system-context.svg), [deployment](diagrams/deployment.svg).

## Packages

| Package | Responsibility | Key files |
|---|---|---|
| `engine` | Canonical `GameState`, continuation stack, command validation, rule execution, bank ledger, seat projection, invariants, journal, snapshots, replay | [`machine.ts`](../packages/engine/src/machine.ts), [`legal.ts`](../packages/engine/src/legal.ts), [`economy.ts`](../packages/engine/src/economy.ts), [`observe.ts`](../packages/engine/src/observe.ts), [`journal.ts`](../packages/engine/src/journal.ts) |
| `oracle` | Independent reference: legality as named conditions, event-stream ledger auditor | [`legality.ts`](../packages/oracle/src/legality.ts), [`auditor.ts`](../packages/oracle/src/auditor.ts) |
| `nn` | Multilayer perceptron, Adam, masked softmax loss, content-addressed serialization | [`mlp.ts`](../packages/nn/src/mlp.ts), [`serialize.ts`](../packages/nn/src/serialize.ts) |
| `agents` | Bot contract and safe fallback, determinization, exact landing model, valuation, opponent model, negotiation, heuristic, search and learned agents, game harness | [`harness.ts`](../packages/agents/src/harness.ts), [`heuristic.ts`](../packages/agents/src/heuristic.ts), [`learned/agent.ts`](../packages/agents/src/learned/agent.ts), [`search.ts`](../packages/agents/src/search.ts) |
| `arena` | Worker pool, game specs, tuning, self-play training, campaigns, statistics, summaries | [`pool.ts`](../packages/arena/src/pool.ts), [`train.ts`](../packages/arena/src/train.ts), [`campaign.ts`](../packages/arena/src/campaign.ts) |
| `protocol` | Wire message types and validation | [`index.ts`](../packages/protocol/src/index.ts) |
| `server` | HTTP and WebSocket room server, rooms, seats, bots, timers, persistence, replay API | [`room.ts`](../packages/server/src/room.ts), [`server.ts`](../packages/server/src/server.ts), [`store.ts`](../packages/server/src/store.ts) |
| `client` | React web client: home, lobby, board, decision panels, deal builder, debt wizard, replay, pass-and-play | [`GameScreen.tsx`](../packages/client/src/ui/GameScreen.tsx), [`DecisionPanel.tsx`](../packages/client/src/ui/DecisionPanel.tsx) |
| `verifier` | Evidence verification and negative controls | [`verify.ts`](../packages/verifier/src/verify.ts), [`negative.ts`](../packages/verifier/src/negative.ts) |

Dependencies point one way: `engine` depends on nothing; `oracle` and `nn` depend only on `engine` for types and hashing; `agents` on `engine` and `nn`; `arena` and `server` on `agents`; `verifier` on all of them except the client.

## State ownership

![Ownership](diagrams/ownership.svg)

The room holds the only canonical `GameState`. Everything else is derived: the journal is appended after each command; observations are computed per viewer on demand; bots and the browser hold observations, never state. Search and the learned agent build throwaway full states from observations (`determinize`), so they cannot see the hidden future ([hidden information](diagrams/hidden-projection.svg)).

## The rules engine

A game is a pure function of `(board, rules, seats, options, seed)` and the ordered list of `(seat, action)` commands. `apply()` validates a command, executes it, then lets the scheduler run operation frames until a decision frame is on top of the stack ([continuations](diagrams/continuations.svg)). The stack makes every intermediate situation (an auction triggered by a decline, a debt opened while paying each opponent, a shortage claim) a plain value that can be snapshotted, projected and replayed. Detailed flows: [auctions](diagrams/auction.svg), [debt and bankruptcy](diagrams/debt.svg), [deal settlement](diagrams/deal-settlement.svg).

Legality has one definition (`validate`), and `legalSet` enumerates the finite parts of a seat's options by asking `validate` about every candidate. The UI explains a disabled control by asking the same function. The independent oracle re-derives legality from the rules text and is compared against the engine in differential tests.

## One command, end to end

![Data path](diagrams/data-path.svg)

## The room server

Each room is a single object running on Node's event loop ([concurrency](diagrams/concurrency.svg)). All state changes, whether a human command, a bot step or a timeout, go through `Room.commit()`: apply, append to the journal, notify bots with their filtered events, send each connection its own projection. Persistence is an append-only journal plus periodic snapshots ([persistence](diagrams/persistence.svg)); restart restores rooms from disk and verifies the journal hashes. Disconnects, timers, host changes and autopilot are covered in [multiplayer recovery](diagrams/multiplayer-recovery.svg).

## Bots and learning

All agents implement one interface (`Agent.act(DecisionContext)`) and see only the seat projection and the legal set. The harness asks the deciding seat first, gives every seat a bounded management window at each turn start, shows new offers to their recipients, and replaces illegal or missing required decisions with `safeFallback`. Training is described in [self-play](diagrams/self-play.svg) and the [model card](MODEL_CARD.md).

## Evidence

![Evidence lineage](diagrams/evidence-lineage.svg)

Campaign records, summaries and acceptance claims are checked by a separate verifier against a trusted checkout ([failure handling](diagrams/failure-recovery.svg), [testing layers](diagrams/testing.svg)).
