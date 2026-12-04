#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run the ordinary sweep runner on the Mountpoint pin with a product build
# that accepts owner-declared Git-link inputs, in both modes.
#
# bash run-mountpoint.sh <product-build> <prepared-inputs> <fresh-scratch>
#
# Run from a built Pymtheg tree. The source-only run has no declaration.
# The trusted offline run declares the prepared Git links, uses the prepared
# Cargo home and puts the scoped pkg-config wrapper first on PATH.
set -euo pipefail
build=$(realpath "${1:?product build}")
inputs=$(realpath "${2:?prepared inputs}")
out=${3:?fresh scratch}
test ! -e "$out"
mkdir -p "$out"
out=$(realpath "$out")
unset NODE_OPTIONS PYMTHEG_RUST_GITLINK_INPUTS
jq -e '[.[] | select(.id == "awslabs/mountpoint-s3" and
  .commit == "64a54c55b9db9fcd5b69910920e07e30cacaab87")] |
  if length == 1 then . else error("Mountpoint pin mismatch") end' \
  sweep/repos-120.json >"$out/manifest.json"

for mode in source offline; do
  scratch="$out/$mode"
  mkdir -p "$scratch"
  case "$mode" in
    source) flags=() ;;
    offline) flags=(--rust-toolchain) ;;
  esac
  (
    # Each mode's own Pymtheg configuration and cache (trust, SCIP).
    export PYMTHEG_CONFIG_HOME="$scratch/config" PYMTHEG_CACHE_HOME="$scratch/cache"
    mkdir -p "$PYMTHEG_CONFIG_HOME" "$PYMTHEG_CACHE_HOME"
    if [ "$mode" = offline ]; then
      export PYMTHEG_RUST_GITLINK_INPUTS="$inputs/declaration.json"
      export CARGO_HOME="$inputs/cargo-home" CARGO_NET_OFFLINE=true
      export PATH="$inputs/bin:$PATH"
    fi
    node scripts/sweep/run.mjs --manifest "$out/manifest.json" \
      --scratch "$scratch" --local-build "$build" --wall-minutes 60 \
      --parallel 1 --output "$scratch/results.json" "${flags[@]}"
  ) >"$scratch/runner.log" 2>&1
  node scripts/sweep/coverage-export.mjs --refresh --scratch "$scratch" \
    --results "$scratch/results.json" --output "$scratch/coverage.json" \
    >"$scratch/export.log" 2>&1
done
printf 'Mountpoint runs written to %s\n' "$out"
