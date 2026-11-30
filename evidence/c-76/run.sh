#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run from the mirrored checkout; all machine-specific inputs come from scratch.
set -u
label=$1
build=$2
shift 2
set +e
/usr/bin/time -f '%M %U %S' -o "$PYM_SCRATCH/$label.rss" timeout --kill-after=10s 900 env "$@" node "$PYM_SCRATCH/$build/dist/cli/main.js" graph index --root "${C76_ROOT:-$PYM_SCRATCH/checkout}" --json > "$PYM_SCRATCH/$label.out" 2> "$PYM_SCRATCH/$label.err"
result=$?
printf '%s\n' "$result" > "$PYM_SCRATCH/$label.exit"
cat "$PYM_SCRATCH/$label.out"
printf 'exit=%s\n' "$result"
