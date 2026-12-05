#!/usr/bin/env bash
# Scripted one-file edit sequences on the dev server: after every edit the
# incremental store must equal a cold index of the same tree (compareRows).
# Run from the mirrored tree root after measure.sh has created the pins:
#   bash evidence/reindex-one-file/equality.sh <label> <repo id> <seed> <count> [flags...]
set -euo pipefail
label=${1:?label}; id=${2:?repo id}; seed=${3:?seed}; count=${4:?count}; shift 4
tree=$(pwd); S=${PYM_SCRATCH:?}
[ -f "$tree/dist/graph/index.js" ] || { npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm run build:core >/dev/null; }
mkdir -p "$S/out"
node scripts/reindex/random-edits.mjs "$tree/dist" "$S" "$id" "$seed" "$count" "$S/out/$label.json" "$@"
node -e 'const r=require(process.argv[1]); const k={}; for (const s of r.steps) k[s.kind]=(k[s.kind]??0)+1; console.log(JSON.stringify({id:r.id,seed:r.seed,steps:r.steps.length,equal:r.equal,kinds:k}))' "$S/out/$label.json"
