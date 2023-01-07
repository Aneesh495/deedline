# ADR 0018: A separate verifier that recomputes rather than reads results

Status: accepted

## Context

A results file can claim anything. Hash manifests only prove that bytes did not change after the manifest was written.

## Decision

`packages/verifier` is a separate package from the arena summarizer. It shares only file formats and the frozen plan constants. It checks the bundle against a trusted checkout and expected commit; expands the plan itself and requires every planned game exactly once; checks each record's structure; replays probe games chosen by a frozen hash rule, auditing them with the oracle; re-executes sampled games with their agents and models; optionally re-trains the first iterations of each training run; recomputes win rates and cluster bootstrap intervals with its own generator; and compares every claim in `ACCEPTANCE.json` with its recomputation. A diagnostic-profile bundle can never verify as accepted (exit status 3).

Semantic negative controls copy a verified bundle, change one meaningful thing, rehash everything so ordinary integrity checks pass, and run the real verifier CLI as a subprocess. Each control must be rejected by the check it targets.

## Consequences

Acceptance cannot be satisfied by editing a summary, swapping a model, forging a game outcome, or running a smaller workload. Verification of a full bundle takes several minutes because of replay, re-execution and re-training; this cost is deliberate.
