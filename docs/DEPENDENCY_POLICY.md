# Dependency policy

Deedline keeps the defining work in its own source: the rules engine, the ledger and invariant checks, the observation projection, the economic analysis, the search and learning code, the room server logic, the verifier and the user interface. Third-party packages are allowed for platform plumbing, rendering and testing only.

## Runtime

| Package | Purpose | Why not written in-house |
|---|---|---|
| `react`, `react-dom` | Browser UI rendering | Mature UI toolkit; game logic stays in the engine |
| `ws` | WebSocket transport for the room server | Protocol plumbing; room semantics are ours |

The engine, agents, neural network code and verifier have no runtime dependencies beyond the Node.js standard library (and in the browser, the Web platform).

## Development and test

| Package | Purpose |
|---|---|
| `typescript` | Static type checking (`tsc --noEmit`). Execution uses Node.js type stripping, so no transpiled output is shipped for server code |
| `vite`, `@vitejs/plugin-react` | Client bundling and dev server |
| `vitest` | Unit, property and integration test runner |
| `fast-check` | Property-based test generation |
| `@playwright/test` | Browser end-to-end tests and screenshots |
| `@types/*` | Type declarations |

## Rules

1. Versions are pinned exactly in `package.json` files and locked in `package-lock.json`.
2. A new dependency needs a row in this file and an entry in [`docs/LICENSES.md`](LICENSES.md) with its license.
3. Packages may not implement game rules, bot strategy, training or verification on our behalf.
4. Licenses must be permissive (MIT, ISC, Apache-2.0, BSD). Copyleft dependencies are not accepted.
5. Graphviz (`dot`) is a host tool used only to render documentation diagrams. It is not a package dependency.
