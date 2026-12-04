# ADR 0015: Seed commitment, journal replay and per-step state hashes

Status: accepted

## Context

Players need assurance that dice and shuffles are not chosen after the fact, and the project needs exact replays for debugging, evidence and the after-game viewer.

## Decision

A room draws a random seed and salt when the game starts and publishes `SHA-256("deedline-seed/1\n" + seed + "\n" + salt)` in the journal header and room view. All randomness comes from the xoshiro128** state inside the game state, so the game is a pure function of the seed and the ordered command list. Each journal entry records the 64-bit FNV-1a fingerprint of the canonical state after the command. The seed and salt are revealed only after the game ends, through the replay endpoint.

## Consequences

- Anyone can recompute the commitment and replay the game; the browser replay screen does this and shows whether the commitment matches.
- A replay detects the first divergent command by hash, which also catches engine version drift.
- Bots cannot peek at future dice: the generator state is excluded from every projection, and agents sample their own worlds.
- The state fingerprint is for divergence detection, not tamper resistance; tamper resistance comes from SHA-256 manifests and replay against the trusted source.
