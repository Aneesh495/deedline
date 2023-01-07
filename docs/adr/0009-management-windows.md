# ADR 0009: When "at any time" management and trading are allowed

Status: accepted

## Context

The instructions let players build, mortgage and trade "at any time", including while in jail. Taken literally in a networked game, a player could mortgage in the middle of another player's rent calculation, or trade away a deed while an auction for a neighbouring deed is running.

## Decision

`managementMode()` in `legal.ts` defines three modes:

- **full** (build, sell, mortgage, lift, propose and answer trades): any solvent seat whenever the top frame is a `turn` frame, before or after the active player's roll.
- **raise** (sell and mortgage only): the debtor during a debt; the deciding seat during a purchase decision; every bidder during an auction; the receiver during a transfer-fee decision.
- **none**: everything else, including operation frames that run without input.

During a debt, trades may involve the debtor only if they bring cash to the debtor, so a debtor cannot strip assets from the creditor's reach. Safety limits (200 management commands and 6 proposals per seat per turn, 8 open offers per game) bound command volume; they are engine options, not rules.

## Consequences

Off-turn building and trading are possible, and the harness gives every seat a bounded management window at each turn start so bots use it too. The rule "you can't spend during someone else's decision" is enforced, which keeps auctions and debts well defined.
