# ADR 0003: The bank as an unlimited source and sink with a balanced ledger

Status: accepted

## Context

The physical game has a money pack and a banker. The instructions say the banker keeps the bank's money separate but do not say what happens if the bank runs out of notes; the commonly cited answer is that the bank never goes broke. Buildings, by contrast, are explicitly finite (32 houses, 12 hotels).

## Decision

Player cash is an integer per seat. The bank has no balance; it records cumulative `paidOut` and `received`. Every movement of money goes through `transfer()` in `economy.ts`, which refuses non-positive or non-integer amounts and overdrafts. The invariant is

    sum(player cash) = startingCash x players + paidOut - received

Building stock is a finite count in `bank.houses` / `bank.hotels`, and the invariant is that board buildings plus bank stock equal the edition's totals.

## Consequences

- Money conservation is a one-line check after every command (`invariants.ts`) and is independently reconstructed from the event stream by the oracle auditor.
- Handicap experiments that change starting cash book the difference against the bank, keeping the equation exact.
- There is no physical-notes rounding; amounts such as a 10 percent fee are rounded up explicitly where a profile defines them.
