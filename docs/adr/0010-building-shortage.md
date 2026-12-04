# ADR 0010: Building shortages through sealed claims and unit auctions

Status: accepted

## Context

"If multiple players want to buy the last House or Hotel, the Banker must auction it." At a table, players announce interest. Online we need to know who "wants" buildings without asking every player on every build.

## Decision

When a seat asks to build, `shortageContested()` computes each player's demand as the units they could place on their sets and pay for at list price right now. If at least one other player has positive demand and total demand exceeds the bank's stock, a `shortage` frame asks every interested player to declare how many units they want. Answers are sealed: the projection shows who has answered, not the counts. If declared demand fits the stock, the requester builds at list price and nobody is asked again for that building type until the next turn. Otherwise each unit is auctioned (opening bid 10, raise 1, payment to the bank) among players with remaining demand, and the winner places it legally.

## Consequences

- No prompts when there is no real contest, which is almost always.
- A house shortage can be created deliberately by holding houses (the "building rush versus hoarding" tension), and bots see it through the same frame.
- The demand estimate is cash-based; a player who could raise cash by mortgaging is not counted until they do. This is documented as a limitation of the formalization.
