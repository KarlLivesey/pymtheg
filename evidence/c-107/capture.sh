#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail
unset NODE_OPTIONS

build=${1:?pass the C-96 build directory}
scratch=${PYM_SCRATCH:?use a dev-server scratch directory}
pin=ce95f3ce555058954f0f2c031ab3fbe117971010
(
  cd "$build"
  sha256sum -c <<'HASHES'
e5367c5223a12a169223b43997fa89e086e148d4c4ab57f1dac5ee2817f48b1c  dist/graph/languages/rust/resolve.js
54bfcb2ee4d047628a1c1440753563b8bb39103a1ddfe04d7c566aaebf7acb2b  dist/graph/languages/rust/index.js
e90b5c1126e07072fcacbd53f332d81c893726ba86c22cba3b5bca687ab3da65  dist/graph/languages/rust/parse.js
HASHES
)

if [[ ! -d node_modules ]]; then
  ln -s "$build/node_modules" node_modules
fi

for role in capture replay; do
  mkdir "$scratch/$role"
  cp -a "$build/dist" "$scratch/$role/dist"
  for support in node_modules package.json grammars; do
    ln -s "$build/$support" "$scratch/$role/$support"
  done
done

checkout="$scratch/checkout"
git init -q "$checkout"
git -C "$checkout" -c core.hooksPath=/dev/null fetch --no-tags --depth=1 \
  https://github.com/bevyengine/bevy.git "$pin"
git -C "$checkout" -c core.hooksPath=/dev/null checkout -q --detach FETCH_HEAD
test "$(git -C "$checkout" rev-parse HEAD)" = "$pin"
test -z "$(git -C "$checkout" status --porcelain)"

request="$scratch/bevy-analysis.v8"
node evidence/c-87/capture-worker.mjs \
  "$scratch/capture/dist/graph/languages/rust/phase-worker.js" "$request"
timeout --signal=INT --kill-after=30 600 node evidence/c-87/capture-run.mjs \
  "$scratch/capture/dist" "$checkout" "$request" 2>&1 | tee "$scratch/capture.log"
sha256sum "$request" | cut -d ' ' -f1
