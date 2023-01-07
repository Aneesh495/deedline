# ADR 0002: An explicit continuation stack for every pending decision

Status: accepted

## Context

A single roll can cascade: move, draw a card, move again, land on an owned deed, owe rent, fail to pay, sell buildings, go bankrupt, auction the returned deeds, and only then continue the turn. Multi-party payments ("collect 10 from every player") can each open a debt. A callback or async design would make this flow impossible to snapshot, replay or show to a client.

## Decision

`GameState.stack` is a stack of plain data frames (`packages/engine/src/types.ts`). Decision frames (`turn`, `buy`, `auction`, `debt`, `shortage`, `place`, `transferFee`, `orderRoll`) wait for a seat. Operation frames (`opLand`, `opPay`, `opAuctionQueue`, `opShortageSale`, `opJailMove`) are popped and executed by the scheduler `run()` in `machine.ts` until a decision frame is on top. A command is validated against the top frame only.

## Consequences

- The whole game is serializable at every step; snapshots are canonical JSON of the state, including the stack.
- What a player must do next is always `top(stack)`, which the UI shows directly and which `decisionSeats()` exposes to the server and bots.
- Interruptions compose: a debt opened while paying each opponent sits on top of the remaining `opPay` queue and the queue resumes after the debt settles.
- Bankruptcy needs an explicit cancellation policy for frames that name the bankrupt seat (`cancelFor` in `machine.ts`, ADR 0006).
- The scheduler has a guard of 100,000 steps; a frame that never settles raises an `InvariantError` instead of hanging.
