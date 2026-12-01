#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run the ordinary sweep runner on the Mountpoint pin with the C-109 build,
# in both modes, then check that a change to a declared native file stops
# the warm answer from being reused.
#
# bash run-mountpoint.sh <built-tree> <prepared-inputs> <fresh-scratch>
#
# Run from the built Pymtheg tree. The source-only run has no declaration.
# The trusted offline run binds the prepared declaration to the pin with
# --rust-inputs (recorded through `pymtheg trust --rust-inputs` in the run's
# own configuration), uses the prepared Cargo home and puts the scoped
# pkg-config wrapper first on PATH. Node runs with its default heap.
set -euo pipefail
build=$(realpath "${1:?built tree}")
inputs=$(realpath "${2:?prepared inputs}")
out=${3:?fresh scratch}
test ! -e "$out"
mkdir -p "$out"
out=$(realpath "$out")
unset NODE_OPTIONS
pin=64a54c55b9db9fcd5b69910920e07e30cacaab87
jq -e --arg pin "$pin" '[.[] | select(.id == "awslabs/mountpoint-s3" and .commit == $pin)] |
  if length == 1 then . else error("Mountpoint pin mismatch") end' \
  sweep/repos-120.json >"$out/manifest.json"

for mode in source offline; do
  scratch="$out/$mode"
  mkdir -p "$scratch"
  (
    # Each mode's own Pymtheg configuration and cache (trust, SCIP).
    export PYMTHEG_CONFIG_HOME="$scratch/config" PYMTHEG_CACHE_HOME="$scratch/cache"
    mkdir -p "$PYMTHEG_CONFIG_HOME" "$PYMTHEG_CACHE_HOME"
    flags=()
    if [ "$mode" = offline ]; then
      export CARGO_HOME="$inputs/cargo-home" CARGO_NET_OFFLINE=true
      export PATH="$inputs/bin:$PATH"
      flags=(--rust-toolchain --rust-inputs "awslabs/mountpoint-s3@$pin=$inputs/declaration.json")
    fi
    node scripts/sweep/run.mjs --manifest "$out/manifest.json" \
      --scratch "$scratch" --local-build "$build" --wall-minutes 60 \
      --parallel 1 --output "$scratch/results.json" "${flags[@]}"
    if [ "$mode" = offline ]; then
      # Native invalidation: one appended comment in a declared FUSE header
      # makes the next index report stale instead of reusing the answer;
      # restored, the explicit index reads the same cached SCIP again.
      attempt=$(jq -r '.repos[0].attempt' "$scratch/results.json")
      checkout="$scratch/$attempt/checkout"
      graph="$checkout/.pymtheg/rebuildable/graph.sqlite"
      test ! -s "$graph-wal"
      cp -p "$graph" "$scratch/runner-warm.sqlite"
      header=$(find "$inputs/fuse" -name fuse.h -path '*include/fuse/*' | head -1)
      cp -p "$header" "$scratch/header.saved"
      trap 'cp -p "$scratch/header.saved" "$header"' EXIT
      printf '/* C-109 native change */\n' >>"$header"
      node "$build/dist/cli/main.js" graph index --root "$checkout" --json \
        >"$scratch/native-changed.json" 2>"$scratch/native-changed.err" || true
      cp -p "$scratch/header.saved" "$header"
      node "$build/dist/cli/main.js" graph index --root "$checkout" --json \
        >"$scratch/native-restored.json" 2>"$scratch/native-restored.err" || true
      test ! -s "$graph-wal"
      cp -p "$graph" "$scratch/native-restored.sqlite"
      cp -p "$scratch/runner-warm.sqlite" "$graph"
    fi
  ) >"$scratch/runner.log" 2>&1
  node scripts/sweep/coverage-export.mjs --refresh --scratch "$scratch" \
    --results "$scratch/results.json" --output "$scratch/coverage.json" \
    >"$scratch/export.log" 2>&1
done
printf 'Mountpoint runs written to %s\n' "$out"
