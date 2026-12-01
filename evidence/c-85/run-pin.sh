#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# C-85: index the exact Microsoft TypeScript pin with two builds (this change
# and the main it is based on), source-only and installed, on the pinned dev
# server with the default Node heap and the 120-minute wall the coverage-120
# sweep gave this pin. Each run has its own scratch directory; the builds are
# local package directories built from `git archive` tarballs.
#
#   evidence/c-85/run-pin.sh <scratch> <head.tar> <main.tar>
set -euo pipefail
scratch=$1
head_tar=$2
main_tar=$3
tree=$(pwd)
for name in head main; do
  build="$scratch/build-$name"
  mkdir -p "$build"
  tar -xf "$( [ "$name" = head ] && echo "$head_tar" || echo "$main_tar" )" -C "$build"
  (cd "$build" && npm ci --no-audit --no-fund >"$scratch/build-$name.log" 2>&1 && npm run build >>"$scratch/build-$name.log" 2>&1)
  # The build's name comes first: run.mjs runs its own command line when the
  # first argument is its own path.
  node -e 'import(process.argv[2]).then(async (m) => console.log(process.argv[1], (await m.localBuild(process.argv[3], process.argv[4])).sha256))' \
    "$name" "$tree/scripts/sweep/run.mjs" "$scratch" "$build" >>"$scratch/builds.txt"
done
node -e 'const r = require(process.argv[1]); require("fs").writeFileSync(process.argv[2], JSON.stringify(r.filter((x) => x.id === "microsoft/TypeScript"), null, 2))' \
  "$tree/sweep/repos-120.json" "$scratch/pin.json"
for name in head main; do
  for mode in source installed; do
    out="$scratch/run-$name-$mode"
    mkdir -p "$out"
    node "$tree/scripts/sweep/run.mjs" --local-build "$scratch/build-$name" --manifest "$scratch/pin.json" \
      --wall-minutes 120 --scratch "$out" --output "$out/results.json" $( [ "$mode" = installed ] && echo --installed ) \
      >"$out/log" 2>&1 &
  done
done
wait
touch "$scratch/done"
