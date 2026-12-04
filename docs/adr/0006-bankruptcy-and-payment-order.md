# ADR 0006: Strict bankruptcy, payment order and cancellation

Status: accepted

## Context

"If you're still in debt, you are bankrupt" leaves open when a player may give up, the order of multi-party payments, and what happens to pending obligations that name someone who just left.

## Decision

- **Strict test.** `bankrupt` is legal only when the debtor's cash is below the debt and their liquidation value (cash, plus half the cost of every building, plus the mortgage value of every unmortgaged deed) is also below it. A player cannot walk away from a debt they could cover. Resigning is separate and counts as bankruptcy to the current creditor, or to the bank.
- **Payment order.** "Pay each player" and "collect from each player" create one payment per solvent opponent in turn order after the card holder. Each payment that cannot be made opens its own debt; the queue resumes after it.
- **Cancellation.** When a seat goes bankrupt, frames naming it are dropped or trimmed (`cancelFor`): its landings, purchase decision, placements and jail move are removed; payments to or from it are removed from queues; it leaves auctions and shortage claims; its open offers are voided. If it held the turn, the turn ends after any auctions of its returned deeds.
- **Transfer to a player creditor.** Buildings are sold to the bank first; the remaining unmortgaged deeds are mortgaged and the mortgage money is part of the cash that passes to the creditor, together with the deeds (all mortgaged) and jail cards.

## Consequences

Chained obligations stay well defined: under the variant profile a creditor who receives mortgaged deeds may itself go into debt for transfer fees and go bankrupt (tested in `bankruptcy-ledger.test.ts`). The liquidation-then-transfer reading means the creditor receives the same total value as the table procedure of handing over mortgaged deeds plus cash.
