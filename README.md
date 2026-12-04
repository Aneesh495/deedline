# Deedline

Deedline is a 2–6 player property-trading game. Buy deeds, bid in auctions, build with limited bank stock, mortgage assets, negotiate trades, and play to the last solvent seat. Play in an invite-only room, share a device in pass-and-play, or start a table against bots.

![An opening bid on the Harbor board](docs/assets/harbor-auction.png)

## Play

Install Node.js 24 and npm. From this checkout:

```sh
npm ci
make room
```

Open [localhost:8787](http://localhost:8787). **Play now** starts a bot table. **Create a private room** gives you a link to share. **Pass and play** runs on one device. The client and server use the same original TypeScript rules engine. Finished rooms have a replay that checks the seed commitment and replays the journal.

## Check the build

| Command | Runs |
|---|---|
| `make build test` | Type checking, client build, and engine, oracle, bot, server and verifier tests |
| `make demo` | A complete headless game with deterministic replay and an independent ledger audit |
| `make bootstrap && make playtest` | Desktop and phone first-session browser tasks |
| `make simulate` | A batch of headless games |
| `make train PROFILE=full` | The three resumable self-play training runs |
| `make acceptance RUN_ID=<new-id> PROFILE=full` | The frozen evaluation and live integration campaign |
| `make verify EVIDENCE=<dir>` | Verify the bundle from its exact source checkout |

The demo seed `demo-1` finishes after 815 turns and 2,747 commands. The replay reproduces the final state and an independent audit recomputes 486 rent charges.

The [build status](docs/BUILD_STATUS.md) records open gates. See the [architecture and diagrams](docs/ARCHITECTURE.md), [pinned rule edition](docs/rules/EDITION.md), [experiment plan](docs/EXPERIMENT_PLAN.md), [findings](docs/FINDINGS.md), and [reproduction steps](docs/REPRODUCIBILITY.md).

## License

MIT. The original Harbor and Meridian boards have their own names, art and card copy. Deedline has no affiliation with Hasbro.
