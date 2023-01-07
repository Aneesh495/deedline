# Reproducing the results

Everything below runs on one machine with Node.js 24 and no network access after `make bootstrap`. Times are for an Apple M2 with 8 cores.

## From a fresh clone

```sh
git clone https://github.com/Aneesh495/deedline && cd deedline
make bootstrap        # npm ci + Chromium for browser tests
make doctor           # what this machine can run
make test             # unit, property, differential, server tests (about 3 minutes)
make demo             # one complete headless game, replayed and audited
```

## Training (about 40 minutes per run)

```sh
make train PROFILE=full     # runs L-A, L-B, L-C one after another; resumable
```

Each run writes `runs/L-<X>/` with checkpoints every 10 iterations. Interrupt at any time and rerun the same command to continue; the result is identical to an uninterrupted run. To compare with the committed models, check `runs/L-A/final.model.json` against `models/L-A.model.json` by id (`make data` prints ids). The committed models were trained at the commits recorded in `models/training/*/source-commit.txt`; a later engine change that does not alter bot decisions (for example the jail-state fix in commit 711f7a5) leaves the first ten iterations reproducible, which the verifier checks.

## Evaluation

```sh
make arena RUN_ID=check CLUSTERS=10    # pilot subset, labeled as such
make acceptance RUN_ID=<new id> PROFILE=full   # the frozen plan, about 1-2 hours
make verify EVIDENCE=evidence/<new id>
```

The acceptance run refuses a dirty tree, an unpushed commit or an existing evidence directory. The verifier needs the trusted checkout (the current directory) and checks the bundle's commit against it.

## Determinism

- Game outcomes depend only on the seed and the command list (`docs/CONTRACTS.md`).
- Arena results are ordered by task index, so worker count and scheduling do not change results.
- Agent randomness is seeded from `(game seed, seat, agent id)`.
- Floating-point evaluation order in the network is fixed (plain loops), so the same weights give the same decisions on any machine running the same Node.js version. Different V8 versions could in principle differ in transcendental functions (`Math.exp`, `Math.tanh`); results were produced with Node.js 24.21.0.
