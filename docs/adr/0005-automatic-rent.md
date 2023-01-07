# ADR 0005: Rent is collected automatically

Status: accepted

## Context

The 2025 instructions keep the old rule that an owner must ask for rent before the next player rolls, otherwise it is forgiven. Online, this turns into a reflex test that favors whoever watches the screen, and bots would never miss it.

## Decision

The engine charges rent at the moment of landing. This is listed as an automation in the feature matrix (R21), not as a rule change: the outcome is the same as a table where every owner remembers to ask.

## Alternatives considered

- A short claim window with a button. Rejected: it adds a timer to every landing, slows bot games, and rewards attention rather than strategy.
- A per-room option. Rejected for the default; it could be added later as a separately labeled variant profile.

## Consequences

Rent recomputation is exact and deterministic, which the oracle auditor checks for every rent payment in differential tests and campaign replays.
