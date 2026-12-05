# Heads-up switch and rotation check, version 1

## Frozen protocol

The first evaluation found a weak four-seat learned policy and a stronger heads-up policy. Test a simple switch on fresh seeds. L-A uses the tuned policy while three or four seats remain solvent, then evaluates actions with its original weights once two seats remain. The same learned weights start immediately in the comparison arm. No network parameters are changed.

The [plan](../../plans/heads-up-switch-v1.json) declares 160 clusters of four candidate seat rotations per arm. Each arm uses 640 attempted games on Harbor, with the original classic profile and a 200-round cap. The three arms have distinct seed namespaces. They share the same budget of matches and rotations. The larger, frozen version 1 evaluation and its calibration verdict remain on record.

- Primary outcome is the switched candidate's wins per scheduled attempt. Success requires the 95% cluster-bootstrap lower bound to exceed 28%, the original practical margin. Report the unchanged learned candidate under the same metric. Capped games remain attempts without a winner. Any missing or errored game prevents a complete trial.
- The calibration arm uses identical tuned heuristics in all four seats. Require identical status, physical winning seat, and turn count across the four rotations within every seed, at least 100 completed games, and exactly 25% candidate wins among those completions. Report the attempted-game rate and capped count as well. Each completed four-rotation seed can yield one candidate win. A capped seed yields zero.
- Report learned and tuned cap counts separately. Independently check scheduled seats, raw journal counts, and at least 12 manifest-selected game replays per matchup.

This follow-up tests one existing model and a small policy change. It does not change the original result or certify a three-model improvement.

## Reproduce

Run from the executable commit of the study.

```sh
mkdir -p runs/heads-up-switch-v1
git rev-parse HEAD > runs/heads-up-switch-v1/source-commit.txt
node packages/arena/src/cli.ts campaign --plan plans/heads-up-switch-v1.json --out runs/heads-up-switch-v1 --workers 4
node tools/audit-headless.ts runs/heads-up-switch-v1
```
