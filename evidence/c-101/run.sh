#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Reproduce the C-101 controls and the selected Arrow test-target receipts
# for unqualified and qualified direct calls.
#
# bash evidence/c-101/run.sh <fresh-scratch> <c-83-dir> <arrow-source> \
#   <graph.sqlite> <index.scip> <scip-receipt.json>
#
# Run from a built Pymtheg tree (npm run build:core). <c-83-dir> is
# evidence/c-83 from commit 633ea9a0. <arrow-source> is a clean copy of
# apache/arrow-rs at 5e2595eac90f715c07ea602e46b1ae21b40b8891. The graph,
# SCIP and receipt are copies of the retained C-93 offline Arrow replay.
# Set RUSTUP_HOME to reuse a toolchain directory that already holds 1.98.1
# with rustc-dev. Aggregate receipts are written to <fresh-scratch>/receipts.
set -euo pipefail
out=${1:?fresh scratch}; c83=$(realpath "${2:?c-83 directory}")
arrow=$(realpath "${3:?arrow source}"); graph=$(realpath "${4:?graph}")
scip=$(realpath "${5:?scip}"); scip_receipt=$(realpath "${6:?scip receipt}")
tree=$PWD
test ! -e "$out"
mkdir -p "$out/receipts"
out=$(realpath "$out")

export RUSTUP_HOME=${RUSTUP_HOME:-$out/rustup}
export RUSTUP_TOOLCHAIN=1.98.1
unset NODE_OPTIONS
CARGO_HOME=$out/rustup-cargo rustup toolchain install 1.98.1 --profile minimal \
  --component rustc-dev,llvm-tools,rust-src,rust-analyzer --no-self-update >"$out/rustup.log" 2>&1
sysroot=$(rustc --print sysroot)
test "$(rustc --version)" = "rustc 1.98.1 (48a229cea 2026-09-01)"

# The evidence driver links the pinned compiler's private crates.
( cd evidence/c-101/driver && CARGO_HOME=$out/rustup-cargo CARGO_TARGET_DIR=$out/driver \
    RUSTC_BOOTSTRAP=1 cargo build --release --locked --offline -q )
driver=$out/driver/release/c101-receipt
wrap() {
  local crate=$1 receipts=$2
  shift 2
  RUSTC_WORKSPACE_WRAPPER=$driver LD_LIBRARY_PATH=$sysroot/lib \
    C101_SYSROOT=$sysroot C101_CRATE=$crate C101_OUT=$receipts RUSTC_BOOTSTRAP=1 "$@"
}

# C-83 controls: its own probe records SCIP and the unstable debug views.
bash "$c83/probe.sh" "$out/c83"
ctl=$out/c83-receipt
mkdir -p "$ctl"
cp -R "$c83/fixture" "$ctl/project"
( cd "$ctl/project"
  export CARGO_HOME=$ctl/cargo-home CARGO_TARGET_DIR=$ctl/target
  wrap attribute_witness "$ctl" cargo test --offline --no-run -p attribute-witness --lib \
    >"$ctl/build.log" 2>&1 )
node evidence/c-101/controls.mjs candidates "$ctl/project" "$out/c83/index.scip" \
  "$ctl/candidates.jsonl"
node evidence/c-101/receipt.mjs "$ctl/attribute_witness.json" "$ctl/candidates.jsonl" \
  "$ctl/project" "$ctl/details.jsonl" >"$ctl/receipt.json"
node evidence/c-101/controls.mjs check "$ctl/details.jsonl" "$ctl/attribute_witness.json" \
  "$out/c83/expanded,hygiene.txt" >"$out/receipts/c83-controls.json"

# Expansion-stack controls.
stack=$out/stack
mkdir -p "$stack"
cp -R evidence/c-101/fixture "$stack/project"
( cd "$stack/project"
  export CARGO_HOME=$stack/cargo-home CARGO_TARGET_DIR=$stack/target
  cargo test --offline --locked >"$stack/test.log" 2>&1
  wrap stack_cases "$stack" cargo test --offline --locked --no-run -p stack-cases --lib \
    >"$stack/build.log" 2>&1 )
grep -q "test result: ok. 8 passed" "$stack/test.log"
node evidence/c-101/stack-controls.mjs candidates "$stack/project" "$stack/candidates.jsonl"
node evidence/c-101/receipt.mjs "$stack/stack_cases.json" "$stack/candidates.jsonl" \
  "$stack/project" "$stack/details.jsonl" >"$stack/receipt.json"
node evidence/c-101/stack-controls.mjs check "$stack/details.jsonl" \
  >"$out/receipts/stack-controls.json"

# Qualified-call controls, with definition facts from the helper crate.
qual=$out/qualified
mkdir -p "$qual"
cp -R evidence/c-101/fixture-qualified "$qual/project"
( cd "$qual/project"
  export CARGO_HOME=$qual/cargo-home CARGO_TARGET_DIR=$qual/target C101_DEFINITIONS=helpers
  cargo test --offline --locked >"$qual/test.log" 2>&1
  wrap qualified_cases "$qual" cargo test --offline --locked --no-run --lib \
    >"$qual/build.log" 2>&1 )
grep -q "test result: ok. 19 passed" "$qual/test.log"
node evidence/c-101/qualified-controls.mjs candidates "$qual/project" "$qual/candidates.jsonl"
node evidence/c-101/qualified.mjs "$qual/qualified_cases.json" "$qual/candidates.jsonl" \
  "$qual/project" "$qual/details.jsonl" "$qual" >"$qual/receipt.json"
node evidence/c-101/qualified-controls.mjs check "$qual/details.jsonl" \
  >"$out/receipts/qualified-controls.json"

# Inherent associated-call controls.
inh=$out/inherent
mkdir -p "$inh"
cp -R evidence/c-101/fixture-inherent "$inh/project"
( cd "$inh/project"
  export CARGO_HOME=$inh/cargo-home CARGO_TARGET_DIR=$inh/target C101_DEFINITIONS=helpers
  cargo test --offline --locked >"$inh/test.log" 2>&1
  wrap inherent_cases "$inh" cargo test --offline --locked --no-run --lib \
    >"$inh/build.log" 2>&1 )
grep -q "test result: ok. 16 passed" "$inh/test.log"
node evidence/c-101/inherent-controls.mjs candidates "$inh/project" "$inh/candidates.jsonl"
node evidence/c-101/inherent.mjs "$inh/inherent_cases.json" "$inh/candidates.jsonl" \
  "$inh/project" "$inh" "$inh/details.jsonl" >"$inh/receipt.json"
node evidence/c-101/inherent-controls.mjs check "$inh/details.jsonl" \
  >"$out/receipts/inherent-controls.json"

# Arrow: the C-83 census cohorts, then one selected Cargo test target.
node evidence/c-101/rows.mjs "$graph" "$scip" "$scip_receipt" "$out/rows.jsonl" \
  "$out/qualified-rows.jsonl" >"$out/census.json"
src=$out/arrow
cp -R "$arrow" "$src"
( cd "$src"
  export CARGO_HOME=$out/arrow-cargo CARGO_TARGET_DIR=$out/arrow-target
  cargo fetch --locked >"$out/fetch.log" 2>&1
  export CARGO_NET_OFFLINE=true
  # Every workspace library records its own definition facts when built.
  C101_DEFINITIONS=$(cargo metadata --no-deps --format-version 1 --offline --locked |
    node -e 'const m = JSON.parse(require("fs").readFileSync(0, "utf8"));
      console.log(m.packages.flatMap((p) => p.targets)
        .filter((t) => t.kind.includes("lib")).map((t) => t.name.replace(/-/g, "_")).join(","))')
  export C101_DEFINITIONS
  for run in 1 2; do
    mkdir -p "$out/parquet-$run"
    touch parquet/src/lib.rs
    wrap parquet "$out/parquet-$run" \
      cargo test --locked --offline --no-run -p parquet --lib >"$out/parquet-$run/build.log" 2>&1
  done
  binary=$(grep -o 'deps/parquet-[0-9a-f]*' "$out/parquet-2/build.log" | head -1)
  cd parquet && "$CARGO_TARGET_DIR/debug/$binary" --list --format terse >"$out/parquet-list.txt" )
grep '"file":"parquet/src/' "$out/rows.jsonl" >"$out/rows-parquet-lib.jsonl"
node evidence/c-101/receipt.mjs "$out/parquet-2/parquet.json" "$out/rows-parquet-lib.jsonl" \
  "$src" "$out/parquet-details.jsonl" >"$out/parquet-receipt.json"
node evidence/c-101/receipt.mjs "$out/parquet-2/parquet.json" "$out/rows.jsonl" \
  "$src" "$out/all-details.jsonl" >"$out/all-receipt.json"
node evidence/c-101/registrations.mjs "$out/parquet-2/parquet.json" \
  "$out/parquet-list.txt" >"$out/registrations.json"
node evidence/c-101/summary.mjs "$out" "$tree" "$graph" "$scip" "$scip_receipt" "$src" \
  >"$out/receipts/arrow-parquet.json"
# The qualified experiment, and the unqualified receipt with definition
# facts for targets in other workspace crates.
node evidence/c-101/receipt.mjs "$out/parquet-2/parquet.json" "$out/rows-parquet-lib.jsonl" \
  "$src" "$out/parquet-details-defined.jsonl" "$out/parquet-1" >"$out/parquet-receipt-defined.json"
node -e 'const fs = require("fs");
  const rows = fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean)
    .filter((line) => JSON.parse(line).file.startsWith("parquet/src/"));
  fs.writeFileSync(process.argv[2], rows.join("\n") + "\n");' \
  "$out/qualified-rows.jsonl" "$out/qualified-rows-parquet-lib.jsonl"
node evidence/c-101/qualified.mjs "$out/parquet-2/parquet.json" \
  "$out/qualified-rows-parquet-lib.jsonl" "$src" "$out/qualified-details.jsonl" \
  "$out/parquet-1" >"$out/qualified-receipt.json"
node evidence/c-101/qualified-summary.mjs "$out" "$src" \
  >"$out/receipts/arrow-parquet-qualified.json"
# Type-relative `Type::name(..)` calls in the same target.
node evidence/c-101/inherent.mjs "$out/parquet-2/parquet.json" \
  "$out/qualified-rows-parquet-lib.jsonl" "$src" "$out/parquet-1" \
  "$out/inherent-details.jsonl" >"$out/inherent-receipt.json"
node -e 'const fs = require("fs");
  const read = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
  const q = read(process.argv[1]), r = read(process.argv[2]);
  const expected = q.selectedQualifiedRows.compilerResolution["type-relative associated call"];
  if (r.typeRelativeCandidates !== expected) throw new Error("type-relative count");
  const { crate, ...rest } = r;
  console.log(JSON.stringify({ selection: q.selection, ...rest }, null, 2));' \
  "$out/receipts/arrow-parquet-qualified.json" "$out/inherent-receipt.json" \
  >"$out/receipts/arrow-parquet-inherent.json"
printf 'C-101 receipts written to %s/receipts\n' "$out"
