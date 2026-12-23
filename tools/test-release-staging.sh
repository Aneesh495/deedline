#!/usr/bin/env bash
# Exercise the actual packager in a disposable checkout with a minimal client.
set -euo pipefail
cd "$(dirname "$0")/.."
release_script="$(pwd)/tools/release.sh"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
mkdir -p "$scratch/repo"/{packages/client/dist,tools,dist/release} "$scratch/bin"
cp "$release_script" "$scratch/repo/tools/release.sh"
cd "$scratch/repo"
printf '{"version":"0.0.0-test"}\n' > package.json
printf '<title>Packager regression fixture</title>\n' > packages/client/dist/index.html
printf '{}\n' > packages/client/package.json
git init -q
git add package.json packages/client/package.json tools/release.sh
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm Fixture
printf 'previous verified release\n' > dist/release/previous
cat > "$scratch/bin/shasum" <<'FAIL'
#!/bin/sh
exit 42
FAIL
chmod +x "$scratch/bin/shasum"
if PATH="$scratch/bin:$PATH" bash tools/release.sh; then
  echo "Packaging did not report a failed checksum command" >&2
  exit 1
fi
test "$(cat dist/release/previous)" = "previous verified release"
test -z "$(find dist -maxdepth 1 -name '.release.*' -print)"
ln -s missing.js packages/client/dist/broken.js
if bash tools/release.sh; then
  echo "Packaging accepted a broken symlink" >&2
  exit 1
fi
test "$(cat dist/release/previous)" = "previous verified release"
rm packages/client/dist/broken.js
mkfifo packages/client/dist/named-pipe
if bash tools/release.sh; then
  echo "Packaging accepted a named pipe" >&2
  exit 1
fi
test "$(cat dist/release/previous)" = "previous verified release"
rm packages/client/dist/named-pipe
bash tools/release.sh
test ! -e dist/release/previous
(cd dist/release && shasum -a 256 -c SHA256SUMS)
tar -xOzf dist/release/deedline-0.0.0-test-web.tar.gz deedline-0.0.0-test/COMMIT | grep -Fx "$(git rev-parse HEAD)"
