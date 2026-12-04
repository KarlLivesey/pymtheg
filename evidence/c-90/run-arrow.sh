#!/bin/sh
# Reuse the same captured request for every measured resolver variant.
# Run after preparing the scratch resolver as described in README.md.
set -eu
unset NODE_OPTIONS
probe="$PYM_SCRATCH/probe/dist"
request="$PYM_SCRATCH/arrow-analysis.v8"
test -s "$request"

run() {
  label=$1
  mode=$2
  early=$3
  imports=$4
  entries=$5
  status=0
  C90_MODE="$mode" C90_RANGE="${6:-first-pass}" C90_OPACITY_LIMIT="${7:-0}" \
    C87_MODE="$early" C87_IMPORT_LIMIT="$imports" \
    C87_FIND_LIMIT="$entries" timeout -s INT -k 20s 900s \
    node evidence/c-87/replay.mjs "$probe" "$request" \
    >"$PYM_SCRATCH/$label.json" 2>"$PYM_SCRATCH/$label.stderr" || status=$?
  echo "$status" >"$PYM_SCRATCH/$label.exit"
  printf '%s exit %s\n' "$label" "$status"
}

if [ "${1:-}" != follow-up ] && [ "${1:-}" != two-passes ]; then
  run main-prefix shadow reference 7748 4000000
  run negative-main-prefix negative reference 7748 4000000
  run early-prefix shadow early 19299 4000000
  run negative-early-prefix negative early 19299 4000000
  run early-hot shadow early 0 3000000
  run negative-early-hot negative early 19300 4000000
  run negative-main-extended negative reference 0 6000000
fi
if [ "${1:-}" != two-passes ]; then
  run negative-main-checkpoint negative reference 0 3000000
  run negative-early-checkpoint negative early 0 3000000
fi
if [ "${1:-}" != follow-up ]; then
  run opacity-prefix negative reference 0 4000000 first-pass 6700
  run negative-opacity-prefix negative reference 0 4000000 two-passes 6700
  run negative-two-extended negative reference 0 6000000 two-passes
fi
