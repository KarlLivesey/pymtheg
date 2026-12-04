#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail
out=${1:?pass a fresh scratch directory}
mkdir -p "$out"
out=$(realpath "$out")
test ! -e "$out/project"
cp -R "$(dirname "$0")/fixture" "$out/project"
node --input-type=module >"$out/ra-config.json" <<'JS'
import { ANALYZER_CONFIG } from "./dist/graph/languages/rust/toolchain.js";
console.log(JSON.stringify(ANALYZER_CONFIG));
JS
export CARGO_HOME="$out/cargo-home"
export CARGO_TARGET_DIR="$out/target"
export CARGO_NET_OFFLINE=true
cd "$out/project"
cargo generate-lockfile --offline
cargo test --offline --locked >"$out/test.stdout" 2>"$out/test.stderr"
if cargo check --offline --locked -p attribute-witness --features competing \
  >"$out/competing.stdout" 2>"$out/competing.stderr"; then
  echo "the competing macro imports unexpectedly compiled" >&2
  exit 1
fi
rg -q 'E0252' "$out/competing.stderr"
for view in expanded,hygiene hir-tree thir-tree; do
  RUSTC_BOOTSTRAP=1 cargo rustc --offline --locked -p attribute-witness --lib -- \
    "-Zunpretty=$view" >"$out/$view.txt" 2>"$out/$view.stderr"
done
RUSTC_BOOTSTRAP=1 cargo rustc --offline --locked -p attribute-witness --lib -- \
  --test -Zunpretty=thir-tree >"$out/test-thir-tree.txt" 2>"$out/test-thir-tree.stderr"
rust-analyzer scip . --config-path "$out/ra-config.json" --output "$out/index.scip" \
  >"$out/scip.stdout" 2>"$out/scip.stderr"
printf 'Fixture checks, expansion dumps and SCIP recorded in scratch.\n'
