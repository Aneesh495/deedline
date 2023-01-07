# ADR 0007: A drawn card goes back before its movement resolves

Status: accepted

## Context

A movement card can land the player on another deck space. "Go back three spaces" from one deck space reaches the other deck on the classic layout. If the first card were still in hand when the second draw happens, a deck could momentarily be one card short, and a deck of one card would be empty.

## Decision

`drawCard` removes the top card, returns it to the bottom (or gives a jail card to the player) and only then applies the effect. The deck invariant (every card exactly once in a deck queue or a hand) holds after every command and is checked in tests.

## Consequences

The projection can expose the returned tail of each deck as public knowledge in order, which matches what a careful player at the table could see. Determinization only shuffles the never-revealed block.
