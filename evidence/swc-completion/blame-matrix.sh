#!/usr/bin/env bash
# blame-matrix.sh BUILD SCRIPTS ROOT OUT [EXPANDO]
# Unscored. For one input root it runs:
# 1. preflight-merged-exports.mjs (the build's TypeScript, sorted roots), then
#    derives three fail lists from the flagged exports: property side,
#    namespace side and both sides;
# 2. blame-run.mjs for the baseline and each variant whose list is non-empty;
# 3. blame-compare.mjs against the baseline (affected names: ^Outer(.|$)).
# With EXPANDO (a file under ROOT), it also builds two controls in OUT:
# order/ (EXPANDO renamed so that sorted order puts it after the namespace)
# and nocollision/ (EXPANDO left out), and runs their baselines.
set -euo pipefail
build=$1 scripts=$2 root=$3 out=$4 expando=${5:-}
mkdir -p "$out"
list() { (cd "$1" && find . -type f | sed 's#^\./##' | grep -E '\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$' | LC_ALL=C sort); }
OUT="$out/preflight.json" node "$scripts/preflight-merged-exports.mjs" \
  "$build/node_modules/typescript" "$root" $(list "$root") > /dev/null
python3 - "$out" <<'EOF'
import json, sys
out = sys.argv[1]
flagged = json.load(open(f"{out}/preflight.json"))["flagged"]
sides = {
    "prop": {f for x in flagged for f in x["propertySide"]},
    "ns": {f for x in flagged for f in x["namespaceSide"]},
}
sides["both"] = sides["prop"] | sides["ns"]
for name, files in sides.items():
    open(f"{out}/{name}.txt", "w").write("".join(f + "\n" for f in sorted(files)))
print("flagged", [x["path"] for x in flagged], {k: len(v) for k, v in sides.items()})
EOF
node "$scripts/blame-run.mjs" "$build" "$root" - "$out/base.json"
variants=()
for v in prop ns both; do
  if [ -s "$out/$v.txt" ]; then
    node "$scripts/blame-run.mjs" "$build" "$root" "$out/$v.txt" "$out/$v.json"
    variants+=("$out/$v.json")
  fi
done
node "$scripts/blame-compare.mjs" '^Outer(\.|$)' "$out/base.json" "${variants[@]}" > "$out/compare.json"
if [ -n "$expando" ]; then
  rm -rf "$out/order" "$out/nocollision"
  cp -r "$root" "$out/order"
  mv "$out/order/$expando" "$out/order/z-$(basename "$expando")"
  cp -r "$root" "$out/nocollision"
  rm "$out/nocollision/$expando"
  for control in order nocollision; do
    OUT="$out/$control-preflight.json" node "$scripts/preflight-merged-exports.mjs" \
      "$build/node_modules/typescript" "$out/$control" $(list "$out/$control") > /dev/null
    node "$scripts/blame-run.mjs" "$build" "$out/$control" - "$out/$control-base.json"
  done
fi
