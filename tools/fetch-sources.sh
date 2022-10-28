#!/usr/bin/env bash
# Fetch third-party sources into sources/cache and check their SHA-256.
# Entries with pinned=true must match exactly (exit 3 on mismatch). Other
# entries are dynamic web pages; a changed hash is reported but not fatal.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
cache="$root/sources/cache"
mkdir -p "$cache"
node -e '
const m = require(process.argv[1]);
for (const s of m.sources) console.log([s.id, s.url, s.sha256 ?? "-", s.pinned ? "1" : "0"].join("\t"));
' "$root/sources/SOURCES.json" > "$cache/.list"
fail=0
while IFS=$'\t' read -r id url sha pinned; do
  out="$cache/$id"
  if [[ ! -f "$out" ]]; then
    curl -sSL -A "Mozilla/5.0" -o "$out" "$url"
  fi
  got="$(shasum -a 256 "$out" | cut -d' ' -f1)"
  if [[ "$got" == "$sha" ]]; then
    echo "ok        $id"
  elif [[ "$pinned" == "1" ]]; then
    echo "MISMATCH  $id expected $sha got $got" >&2
    fail=1
  else
    echo "observed  $id $got (dynamic page, not pinned)"
  fi
done < "$cache/.list"
exit $(( fail * 3 ))
