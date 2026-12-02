#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# C-112 production grammar candidate. Run from a dev-server mirror of the
# candidate checkout, after `$PYM_SCRATCH/base.tar` holds `git archive` of the
# base commit (1300302d). Writes logs and JSON receipts under
# $PYM_SCRATCH/prod; summarize with production-summary.mjs.
#   bash evidence/c-112/production.sh grammar   two builds of the manifest
#   bash evidence/c-112/production.sh controls  base/candidate controls
#   bash evidence/c-112/production.sh checks    build, format, focused, full
set -uo pipefail
S=${PYM_SCRATCH:?use a dev-server scratch directory}
O=$S/prod
mkdir -p "$O"
unset NODE_OPTIONS
export TREE_SITTER=$S/ts/bin/tree-sitter
cand=$PWD
base=$S/base
pin=ce95f3ce555058954f0f2c031ab3fbe117971010
step() { # name command...
  local name=$1; shift
  "$@" >"$O/$name.log" 2>&1
  local rc=$?
  echo "{\"step\":\"$name\",\"exit\":$rc}" | tee -a "$O/steps.jsonl"
  return 0
}

case ${1:?grammar or controls} in
grammar)
  [ -x "$TREE_SITTER" ] || cargo install tree-sitter-cli@0.27.2 --locked \
    --root "$S/ts" >"$O/cli-install.log" 2>&1
  "$TREE_SITTER" --version >"$O/cli-version.log"
  rm -rf "$base" && mkdir -p "$base" && tar -xf "$S/base.tar" -C "$base"
  sha256sum grammars/rust/patches/*.patch >"$O/patches.sha256"
  # Base control: the unchanged manifest still builds the shipped bytes.
  (cd "$base" && step base-verify node grammars/build.mjs rust)
  # Candidate: build and write, then a second, independent verify build.
  step candidate-write node grammars/build.mjs rust --write
  step candidate-verify node grammars/build.mjs rust
  sha256sum "$base/grammars/rust/tree-sitter-rust.wasm" \
    grammars/rust/tree-sitter-rust.wasm >"$O/wasm.sha256"
  ;;
controls)
  (cd "$base" && step base-install npm ci --ignore-scripts --no-audit --no-fund)
  (cd "$base" && step base-build npm run build:core)
  step candidate-install npm ci --ignore-scripts --no-audit --no-fund
  step candidate-build npm run build:core
  # The dedicated regression: fails on base, passes on the candidate.
  cp test/graph-rust-tuple-attributes.test.mjs "$base/test/"
  (cd "$base" && step regression-base node --import ./test/isolated-config.mjs \
    --test test/graph-rust-tuple-attributes.test.mjs)
  step regression-candidate node --import ./test/isolated-config.mjs \
    --test test/graph-rust-tuple-attributes.test.mjs
  # Exact unmodified Bevy source at its pin.
  if [ ! -d "$S/bevy/.git" ]; then
    git init -q "$S/bevy"
    git -C "$S/bevy" -c core.hooksPath=/dev/null fetch -q --no-tags --depth=1 \
      https://github.com/bevyengine/bevy.git "$pin"
    git -C "$S/bevy" -c core.hooksPath=/dev/null checkout -q --detach FETCH_HEAD
  fi
  { git -C "$S/bevy" rev-parse HEAD; git -C "$S/bevy" status --porcelain | wc -l
    sha256sum "$S/bevy/crates/bevy_render/src/lib.rs"; } >"$O/bevy.txt"
  for r in base cand; do
    root=$base; [ $r = cand ] && root=$cand
    step "corpus-$r" sh -c "node evidence/c-112/corpus-parse.mjs '$root' '$S/bevy' > '$O/corpus-$r.json'"
    step "tuple-$r" sh -c "node evidence/c-112/tuple-controls.mjs '$root' '$S/bevy/crates/bevy_render/src/lib.rs' > '$O/tuple-$r.json'"
  done
  step corpus-compare sh -c "node evidence/c-112/corpus-parse.mjs compare '$O/corpus-base.json' '$O/corpus-cand.json' > '$O/corpus-compare.json'"
  rm -rf "$S/graph-controls" && mkdir -p "$S/graph-controls"
  step graph-controls sh -c "node evidence/c-112/graph-controls.mjs '$base' '$cand' '$S/graph-controls' > '$O/graph-controls.json'"
  rm -rf "$S/rustc" && mkdir -p "$S/rustc"
  step rustc-controls sh -c "bash evidence/c-112/rustc-controls.sh '$S/rustc' > '$O/rustc.jsonl'"
  ;;
checks)
  step build npm run build
  step format-check npm run format:check
  step focused node --import ./test/isolated-config.mjs --test \
    test/graph-rust-tuple-attributes.test.mjs test/graph-rust-grammar.test.mjs \
    test/grammar-vendored.test.mjs test/graph-tree-sitter.test.mjs \
    test/licence-tags.test.mjs
  step full-test npm test
  ;;
esac
