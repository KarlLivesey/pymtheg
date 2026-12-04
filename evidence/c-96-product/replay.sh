#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

mode=${1:?expected bare or installed}
case "$mode" in
  bare) args=() ;;
  installed) args=(--installed) ;;
  *) exit 64 ;;
esac

unset NODE_OPTIONS PYMTHEG_CONFIG_HOME PYMTHEG_CACHE_HOME
stage=${PYM_SCRATCH:?}/production/$mode
mkdir -p "$stage/temporary"
export PYM_SCRATCH=$stage
export TMPDIR=$stage/temporary
node --input-type=module - "$stage/pnpm-pin.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const pin = JSON.parse(readFileSync("sweep/repos-120.json", "utf8"))
  .find(row => row.id === "pnpm/pnpm");
if (pin.commit !== "ca0618973bc421cbf8a76e30d897ecf43d12029c") throw Error("Unexpected pin");
writeFileSync(process.argv[2], JSON.stringify([pin]));
JS
node --import ./scripts/isolated-home.mjs scripts/sweep/run.mjs \
  --local-build . --manifest "$stage/pnpm-pin.json" \
  --scratch "$stage" --wall-minutes 60 --parallel 1 --output "$stage/run.json" "${args[@]}"
node scripts/sweep/coverage-export.mjs --refresh --results "$stage/run.json" \
  --scratch "$stage" --output "$stage/export.json"
