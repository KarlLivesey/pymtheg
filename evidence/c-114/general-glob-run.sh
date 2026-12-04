#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Run on the pinned dev server. Arguments are retained read-only inputs.
set -euo pipefail
base=${1:?pass the C-112 replay-with build root}
capture=${2:?pass the all-recovered request}
run=${PYM_SCRATCH:?}/general-glob
mkdir "$run"
unset NODE_OPTIONS
printf '%s  %s\n' \
  92a9b733270fbb637e773b441cc64aa2a97574ec4939f6608d2d913e86965439 \
  "$base/dist/graph/languages/rust/resolve.js" | sha256sum -c --quiet
for role in base candidate; do
  mkdir "$run/$role"
  cp -a "$base/dist" "$run/$role/dist"
  for resource in grammars node_modules package.json; do
    ln -s "$(readlink -f "$base/$resource")" "$run/$role/$resource"
  done
done
cp "$capture" "$run/request.v8"
printf '%s  %s\n' \
  dd6fad5e8b190183811ff20c9b53722e4a00e088621bfde0040b1a5d3407e3d0 \
  "$run/request.v8" | sha256sum -c --quiet
node evidence/c-114/general-glob-patch.mjs "$run/candidate/dist/graph/languages/rust/resolve.js"
for role in base candidate; do
  node evidence/c-114/general-glob-meter.mjs "$run/$role/dist/graph/languages/rust/resolve.js"
done
export C107_SCOPED_MODE=filter C107_FIND_LIMIT=16000000
node evidence/c-114/general-glob-controls.mjs "$run/base" "$run/candidate" \
  "$run/controls" > "$run/controls.json"
for role in base candidate; do
  timeout --signal=INT --kill-after=30 3600 \
    node evidence/c-114/general-glob-replay.mjs "$run/$role/dist" \
    "$run/request.v8" > "$run/bevy-$role.json" 2> "$run/bevy-$role.stderr"
done
node evidence/c-114/general-glob-summary.mjs "$run"
