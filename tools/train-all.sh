#!/usr/bin/env bash
# Train the three independent learned runs of experiment plan v1, one after
# another (each run uses every worker). Resumable: rerunning continues any
# run that has a latest.json checkpoint and skips runs that have a final model.
#   tools/train-all.sh [profile]   (default: full)
set -euo pipefail
cd "$(dirname "$0")/.."
profile="${1:-full}"
for run in A B C; do
  id="L-$run"
  [[ "$profile" != "full" ]] && id="$profile-L-$run"
  dir="runs/$id"
  mkdir -p "$dir"
  if [[ -f "$dir/final.model.json" ]]; then
    echo "$id already finished"
    continue
  fi
  git rev-parse HEAD > "$dir/source-commit.txt"
  resume=""
  [[ -f "$dir/latest.json" ]] && resume="--resume"
  echo "training $id (profile $profile) $resume"
  node packages/arena/src/cli.ts train --run-id "$id" --seed "train-$run" --profile "$profile" --out "$dir" $resume >> "$dir/stdout.log" 2>&1
done
echo "all runs finished"
