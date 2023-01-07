# ADR 0008: Open-outcry auctions with pass reset, cash-limited bids and auto-pass

Status: accepted

## Context

The 2025 instructions specify an opening bid of 10, raises of at least 1, no turn order, and that the banker ends the auction when nobody will raise. A networked game needs a precise end condition and a defense against stale bids.

## Decision

- Every solvent player is a bidder, including the one who declined to buy.
- A seat "passes" at the current price. A new high bid clears all passes, so every other bidder gets a chance to answer it.
- The auction closes when every bidder except the leader has passed.
- A bid may not exceed the bidder's cash on hand; a bidder may sell or mortgage during the auction to raise more, but may not spend.
- Bidders who could not reach the next bid even after liquidating everything are passed automatically.
- Commands carry the state sequence number they were made against; a bid sent against an older state is rejected as stale by the server.

## Alternatives considered

Sealed bids or a fixed bidding order would be simpler to implement but contradict "you don't need to follow turn order". A countdown timer would make the result depend on network latency.

## Consequences

Auctions always terminate: the number of distinct bids is bounded by total cash, and passes accumulate monotonically between bids. The bid ladder exposed to bots is finite, while humans can type any amount.
