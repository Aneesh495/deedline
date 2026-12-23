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
# A web release must contain self-contained regular assets; symlinks can
# reference paths that do not exist for the user after extraction.
bad_asset="$(find packages/client/dist ! -type d ! -type f -print -quit)"
if [[ -L packages/client/dist || -n "$bad_asset" ]]; then
  echo "client build contains a non-regular asset" >&2
  exit 2
fi
mkdir -p dist
stage="$(mktemp -d dist/.release.XXXXXX)"
out="$stage/output"
release=dist/release
cleanup() {
  if [[ -e "$stage/previous" && ! -e "$release" ]]; then
    # Retain the staged backup if restoration itself is not possible.
    mv "$stage/previous" "$release" || return
  fi
  rm -rf "$stage"
}
trap cleanup EXIT
mkdir -p "$out"
name="deedline-$version"
git archive --format=tar.gz --prefix="$name/" -o "$out/$name-src.tar.gz" "$commit"
mkdir -p "$stage/$name"
git archive --format=tar "$commit" | tar -x -C "$stage/$name"
cp -R packages/client/dist "$stage/$name/packages/client/dist"
# A builder may already have produced AppleDouble files in dist.
find "$stage/$name/packages/client/dist" -type f -name '._*' -delete
printf '%s\n' "$commit" > "$stage/$name/COMMIT"
tar -czf "$out/$name-web.tar.gz" -C "$stage" "$name"
(cd "$out" && shasum -a 256 ./*.tar.gz > SHA256SUMS)
if [[ -e "$release" ]]; then mv "$release" "$stage/previous"; fi
mv "$out" "$release"
echo "packaged $name at $commit:"
cat "$release/SHA256SUMS"
