# ADR 0017: Models are identified by the hash of their content

Status: accepted

## Context

Evaluation claims are about a specific set of weights. File names and run labels can be swapped.

## Decision

A model's id is the SHA-256 of its canonical architecture description followed by the raw float32 bytes of every parameter tensor (`modelId` in `packages/nn/src/serialize.ts`). Loading recomputes the id and refuses a file whose content does not match its declared id or an expected id. Plans pin model ids, the campaign records them, the server logs the expert model id, and the verifier recomputes ids from the bytes in the trusted checkout.

## Consequences

The "wrong model id" negative control is a semantic check: the verifier rejects a bundle that names one model while the committed bytes hash to another, and agent re-execution of sampled games fails if the weights differ. Retraining the first ten iterations of each run from its recorded configuration reproduces the saved checkpoint id exactly.
