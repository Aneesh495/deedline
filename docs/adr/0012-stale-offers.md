# ADR 0012: Offers carry a fingerprint and become void when their assets change

Status: accepted

## Context

In a live game an offer can sit while the game moves on: the proposer mortgages the deed, builds on the set, spends the cash, or the deed changes hands in another trade. Accepting such an offer would settle something neither party agreed to.

## Decision

An offer stores a fingerprint of every named deed (owner, mortgage flag, level) and jail card holder. After every command the engine closes offers whose fingerprint no longer matches or whose sides are no longer held (`voidStaleOffers`), with result `stale`. Acceptance re-validates the same conditions. Offers expire after two turn starts; a counter-offer closes the original; a bankruptcy voids every offer involving that seat.

## Consequences

"Simultaneous stale decisions" are impossible: the server applies commands one at a time, and an acceptance that arrives after a conflicting change is rejected with `offerStale` or `offerUnknown`. Players see why in the UI. Bots remember refused or expired deals and back off for six turns, which keeps negotiation from repeating the same offer every turn.
