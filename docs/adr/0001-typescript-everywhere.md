# ADR 0001: One TypeScript codebase for engine, server, bots and client

Status: accepted

## Context

The rules engine has to run in four places: the room server, the browser (pass-and-play and replay), the headless arena with worker threads, and the verifier. Any second implementation of the rules would drift. The options were a native core (Rust compiled to WebAssembly and to a Node addon) or TypeScript throughout.

## Decision

Write everything in TypeScript. Server-side code runs directly from `.ts` sources with Node.js 24 type stripping (`erasableSyntaxOnly` keeps the code compatible with stripping), so there is no build step for the server, arena or verifier. The client is bundled with Vite. `tsc --noEmit` type-checks the whole tree in one pass.

## Consequences

- One engine package is imported by every consumer; replays in the browser, the server and the verifier use identical code.
- Throughput is lower than a native core. Measured on an Apple M2: about 60,000 random legal engine commands per second single-threaded and 8 to 10 complete four-bot heuristic games per second across 7 workers (see `make bench`). That is enough for 11,000-game campaigns and 6,000-game training runs in under an hour each.
- Type stripping forbids TypeScript features that emit code (enums, parameter properties, namespaces). Classes declare fields explicitly.
- Numeric code (the MLP) is written against `Float32Array`/`Float64Array` with explicit loops rather than a tensor library; this keeps the learning code inside the project and deterministic across runs.
