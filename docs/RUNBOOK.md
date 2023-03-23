# Operations and recovery runbook

## Running a server

```sh
make build
PORT=8787 HOST=0.0.0.0 DATA_DIR=/var/lib/deedline node packages/server/src/main.ts
```

Health: `GET /api/health` returns rooms, connections, uptime and memory. Put a TLS proxy in front for public use; forward `/api` and `/ws` (WebSocket upgrade).

## Symptoms and actions

| Symptom | Cause | Action |
|---|---|---|
| A room is listed as "could not restore" at startup | journal hash mismatch: the journal was edited, or the engine changed behavior since the game started | Keep the room directory; replay with `node tools/replay.ts --file` on an exported replay to find the first divergent entry; restore the engine version that wrote it, or leave the room archived |
| Last command of a game missing after a crash | torn final journal line | Restore resets the append boundary to the verified prefix. Clients can resend an unacknowledged command. |
| Replay missing after a crash on the winning move | room phase write interrupted after the last journal append | A restart replays the terminal command and repairs the stored phase. |
| Players stuck on "Reconnecting" | server down or proxy not forwarding upgrades | Check `/api/health`; check the proxy's WebSocket configuration |
| A player left and the game waits | takeover disabled and no timer | Host enables the timer in the next room; the player can rejoin with the same browser at any time |
| Expert bots play like search bots | model file missing or failed verification | Server log names the loaded model id; run `make data` |
| Disk filling | many finished rooms | Finished rooms are small (a few hundred KB); archive `DATA_DIR/rooms/<id>` directories of finished games |

## Training interruptions

Rerun `make train PROFILE=full`; runs with `latest.json` resume, finished runs are skipped. To restart one run from scratch, move its `runs/L-<X>` directory aside first (do not delete it until the new run has finished).

## Evidence problems

The campaign writes `VERIFY.json` with each failed check, the first errors and any open acceptance gates. A failed `source-identity` usually means verifying against a different checkout; check out the bundle's commit. Never edit a bundle to make it pass; produce a new run with a new `RUN_ID`.

## Backups

Room data: copy `DATA_DIR` while the server runs (journals are append-only and snapshots are written by atomic rename, so a copy is consistent per file). Training: `runs/` checkpoints; models that matter are committed under `models/`.
