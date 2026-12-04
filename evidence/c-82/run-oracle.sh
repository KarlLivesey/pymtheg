#!/bin/bash
# C-82: runs the pinned Deno oracle over every file under a checkout prefix.
# Usage: run-oracle.sh <checkout copy> <deno binary> <prefix> <out dir>
# The checkout is a disposable copy: a probe file is written at its root.
# Deno runs twice: with network, and in a network namespace without it.
set -eu
checkout=$1 deno=$2 prefix=$3 out=$4
mkdir -p "$out"
probe=__c82_probe.ts
( cd "$checkout" && find "$prefix" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.mts' -o -name '*.js' -o -name '*.mjs' \) \
    -not -name '*.d.ts' -not -path '*/node_modules/*' | sort |
  sed 's|.*|import "./&";|' > "$probe" )
wc -l < "$checkout/$probe" > "$out/probe-count.txt"
export DENO_NO_UPDATE_CHECK=1 NO_COLOR=1
( cd "$checkout" && DENO_DIR="$out/deno-dir-online" "$deno" info --json --no-lock "$probe" > "$out/deno-online.json" 2> "$out/deno-online.err" ) || echo "online exit $?" >> "$out/deno-online.err"
( cd "$checkout" && DENO_DIR="$out/deno-dir-offline" unshare --user --map-root-user --net -- "$deno" info --json --no-lock "$probe" > "$out/deno-offline.json" 2> "$out/deno-offline.err" ) || echo "offline exit $?" >> "$out/deno-offline.err"
rm -f "$checkout/$probe"
