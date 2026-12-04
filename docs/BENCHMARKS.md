# Benchmark methodology

`make bench` runs [`tools/bench.ts`](../tools/bench.ts) on one thread and writes `runs/bench.json`. Each micro-benchmark is repeated (3 to 5 times) and the median rate is reported, so one slow repeat (garbage collection, a background process) does not dominate. Game benchmarks run complete games against three tuned heuristics with a 800-turn cap and report games per second, turns per second, and the mean wall time the measured seat spent per command.

What is measured:

| Benchmark | Unit of work |
|---|---|
| engine commands | one random legal command applied, including validation, scheduling and projection-free execution |
| state clone | `cloneState` of a mid-game four-seat state |
| seat observation | `observe` of the same state |
| legal set | `legalSet` (validates every enumerable candidate) |
| invariant check | full `checkInvariants` |
| state hash | canonical JSON plus FNV-1a |
| snapshot round trip | `makeSnapshot` then verified `readSnapshot` |
| observation encoding | `encode` to 441 features |
| value network evaluation | encode plus forward pass plus masked softmax |
| games | complete games with the named seat 0 agent |

The arena's multi-threaded throughput is reported separately by every campaign (`campaign.json` `seconds` against `requested`), because it depends on the worker count.

Results from the release machine are in [`results/bench.json`](results/bench.json) with the date, Node.js version and CPU model.
