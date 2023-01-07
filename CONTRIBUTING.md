# Contributing

## Setup

```sh
make bootstrap && make doctor && make test
```

## Ground rules

- **Rules changes** go in a new rule profile version, never as an edit to `classic-2025` behavior. Add a feature-matrix row, a test with loaded dice, and the matching condition in the oracle; the differential test must pass.
- **Every money movement** goes through `transfer()`. Every new frame type needs a cancellation rule in `cancelFor()` and a projection in `observe()`.
- **Privacy**: anything new in `GameState` that a seat should not see must be removed or sealed in `observe()`, and the hidden-future invariance test must still pass.
- **Bots** may use only `observe()` and `legalSet()`. A bot that needs a full state must build it with `determinize()`.
- **Experiments**: do not change `docs/EXPERIMENT_PLAN.md` or `plans/eval-v1.json`. A new protocol gets a new version and a new plan file; earlier results stay.
- **Prose**: plain technical writing. `make docs` renders diagrams, checks links and flags em dashes and filler words in documents and comments.

## Before a pull request

```sh
make build test docs
```

Commits should be focused: one behavior or fix with its tests and documentation.
