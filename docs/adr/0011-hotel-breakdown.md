# ADR 0011: Breaking hotels when the bank lacks houses

Status: accepted

## Context

Selling one hotel returns it and gives back four houses. If the bank holds fewer than four houses, the exchange is impossible, and a player in debt could be stuck with an unsellable hotel. The instructions do not cover this case.

## Decision

Single-level selling of a hotel requires four houses in the bank (`hotelBreakNeedsHouses`). In addition, `sellGroup` sells a whole color set down to any even target in one exchange with the bank: the net houses the player keeps must be available in stock, and the refund is half the cost of every level removed. For example, three hotels with three houses in the bank can be sold down to one house on each street, but not to two.

## Consequences

A debtor can always reach cash: selling a set all the way to zero needs no houses from the bank. The UI offers "Sell set down" in the debt wizard; the safe fallback for bots uses it when nothing else is legal. The case is covered by `buildings.test.ts` and by the differential oracle.
