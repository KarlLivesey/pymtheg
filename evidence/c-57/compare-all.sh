#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# C-57: the 19-pin comparison against main. The pins are the Rust entries
# of sweep/repos.json except swc, cloned at their commits with
#   node evidence/c-21/clone-pins.mjs <manifest.json> --into PINS_DIR
# Each pin is compared on its own scratch, at most five at a time.
# Usage: compare-all.sh MAIN_DIST PINS_DIR OUT_DIR
set -u
main="$1"; pins="$2"; out="$3"; mkdir -p "$out"
for pin in "$pins"/*; do
  name="$(basename "$pin")"
  mkdir -p "$PYM_SCRATCH/job-$name"
  PYM_SCRATCH="$PYM_SCRATCH/job-$name" bash evidence/c-57/compare-pins.sh \
    "$main" dist "$out" "$pin" > "$out.$name.line" 2>&1 &
  while [ "$(jobs -rp | wc -l)" -ge 5 ]; do sleep 5; done
done
wait
cat "$out".*.line
