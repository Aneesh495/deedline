# ADR 0016: Bots see exactly the seat projection

Status: accepted

## Context

"No hidden cheating" has to be enforced by construction, not by convention. Search-based agents need complete states to simulate.

## Decision

Agents receive `observe(state, seat)` and `legalSet(...)`, the same values the client renders. Search and the learned agent build complete states with `determinize()`, filling unseen deck positions from their own generator and giving the dice a fresh stream. A test shuffles the hidden part of real states and replaces the generator; every seat's projection must be byte-identical, so no decision can depend on the hidden future.

## Consequences

Bots are honest by construction, the server can run them with the same code path as humans, and the projection doubles as the privacy boundary checked in browser traces. Agents cannot exploit the actual deck order, so their card-related planning is genuinely under uncertainty.
