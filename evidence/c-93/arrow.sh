#!/bin/sh
# Run the ordinary benchmark and exporter on the fixed Arrow pin.
set -eu
unset NODE_OPTIONS
mode=$1
attempt=${2:-1}
scratch="$PYM_SCRATCH/arrow-$mode-$attempt"
test ! -e "$scratch"
mkdir -p "$scratch"
jq -e '[.[] | select(.id == "apache/arrow-rs" and
  .commit == "5e2595eac90f715c07ea602e46b1ae21b40b8891")] |
  if length == 1 then . else error("Arrow pin mismatch") end' \
  sweep/repos-120.json >"$scratch/manifest.json"

case "$mode" in
  source) set -- ;;
  offline) set -- --rust-toolchain ;;
  *) exit 64 ;;
esac
run=0
node scripts/sweep/run.mjs --manifest "$scratch/manifest.json" \
  --scratch "$scratch" --local-build . --wall-minutes 60 --parallel 1 \
  --output "$scratch/results.json" "$@" || run=$?
echo "$run" >"$scratch/runner.exit"
test "$run" -eq 0
node scripts/sweep/coverage-export.mjs --refresh --scratch "$scratch" \
  --results "$scratch/results.json" --output "$scratch/coverage.json"
