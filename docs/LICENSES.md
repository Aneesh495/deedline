# Dependency licenses

Versions are pinned in `package-lock.json`. Only direct dependencies are listed; their transitive dependencies are recorded with licenses in each evidence bundle's `ENVIRONMENT.json`.

| Package | Version | License | Use |
|---|---|---|---|
| react | 19.3.1 | MIT | client rendering |
| react-dom | 19.3.1 | MIT | client rendering |
| ws | 8.23.1 | MIT | WebSocket server and test clients |
| typescript | 7.0.2 | Apache-2.0 | type checking |
| vite | 8.4.1 | MIT | client bundling |
| @vitejs/plugin-react | 6.3.1 | MIT | client bundling |
| vitest | 5.1.2 | MIT | tests |
| fast-check | 4.11.0 | MIT | property tests |
| @playwright/test | 1.65.2 | Apache-2.0 | browser tests |
| @types/node, @types/react, @types/react-dom, @types/ws | pinned | MIT | type declarations |

Host tools: Node.js 24 (MIT), Graphviz `dot` for rendering diagrams (EPL-1.0, not distributed), Chromium headless shell downloaded by Playwright for browser tests (BSD-style, not distributed).

The engine, agents, neural network code, oracle, verifier and server logic have no third-party runtime dependencies beyond Node.js and `ws`.
