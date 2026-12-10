#!/usr/bin/env bash
# Package a release from the current commit:
#   dist/release/deedline-<version>-src.tar.gz   git archive of the commit
#   dist/release/deedline-<version>-web.tar.gz   built client, server sources, models, plans
#   dist/release/SHA256SUMS
# Refuses to package a dirty tree so the archive matches a published commit.
set -euo pipefail
# Disable macOS copyfile metadata in the portable tar archive.
export COPYFILE_DISABLE=1
cd "$(dirname "$0")/.."
version="$(node -p "require('./package.json').version")"
commit="$(git rev-parse HEAD)"
if [[ -n "$(git status --porcelain --untracked-files=no)" ]]; then
  echo "release needs a clean working tree" >&2
  exit 2
fi
[[ -f packages/client/dist/index.html ]] || { echo "build the client first (make build)" >&2; exit 2; }
out="dist/release"
rm -rf "$out"
mkdir -p "$out"
name="deedline-$version"
git archive --format=tar.gz --prefix="$name/" -o "$out/$name-src.tar.gz" "$commit"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/$name"
git archive --format=tar "$commit" | tar -x -C "$stage/$name"
cp -R packages/client/dist "$stage/$name/packages/client/dist"
# A builder may already have produced AppleDouble files in dist.
find "$stage/$name/packages/client/dist" -type f -name '._*' -delete
printf '%s\n' "$commit" > "$stage/$name/COMMIT"
tar -czf "$out/$name-web.tar.gz" -C "$stage" "$name"
(cd "$out" && shasum -a 256 ./*.tar.gz > SHA256SUMS)
echo "packaged $name at $commit:"
cat "$out/SHA256SUMS"
