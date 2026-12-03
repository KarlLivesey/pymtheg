#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# C-112 build roots and fresh Bevy checkout in scratch. Copies the C-96 build
# (checked against the C-107 capture hashes) twice: `stock` keeps the shipped
# Rust grammar and `candidate` takes the scratch grammar. Nothing in the
# checkout or in the C-96 build is changed.
#   bash setup.sh <C-96 build dir> <candidate.wasm>
set -euo pipefail
build=${1:?pass the C-96 build directory}
candidate=${2:?pass the scratch candidate .wasm}
scratch=${PYM_SCRATCH:?use a dev-server scratch directory}
pin=ce95f3ce555058954f0f2c031ab3fbe117971010
(
  cd "$build"
  sha256sum -c --quiet <<'HASHES'
e5367c5223a12a169223b43997fa89e086e148d4c4ab57f1dac5ee2817f48b1c  dist/graph/languages/rust/resolve.js
54bfcb2ee4d047628a1c1440753563b8bb39103a1ddfe04d7c566aaebf7acb2b  dist/graph/languages/rust/index.js
e90b5c1126e07072fcacbd53f332d81c893726ba86c22cba3b5bca687ab3da65  dist/graph/languages/rust/parse.js
421c975a56284d9277490d31ee455285d0a23a769490f4bc3a0dbcaeae57a4a2  grammars/rust/tree-sitter-rust.wasm
HASHES
)
for role in stock candidate; do
  root="$scratch/roots/$role"
  mkdir -p "$root"
  cp -a "$build/dist" "$root/dist"
  cp -a "$build/grammars" "$root/grammars"
  ln -s "$build/node_modules" "$root/node_modules"
  ln -s "$build/package.json" "$root/package.json"
done
cp "$candidate" "$scratch/roots/candidate/grammars/rust/tree-sitter-rust.wasm"
sha256sum "$scratch"/roots/*/grammars/rust/tree-sitter-rust.wasm

checkout="$scratch/bevy"
git init -q "$checkout"
git -C "$checkout" -c core.hooksPath=/dev/null fetch -q --no-tags --depth=1 \
  https://github.com/bevyengine/bevy.git "$pin"
git -C "$checkout" -c core.hooksPath=/dev/null checkout -q --detach FETCH_HEAD
test "$(git -C "$checkout" rev-parse HEAD)" = "$pin"
test -z "$(git -C "$checkout" status --porcelain)"
sha256sum "$checkout/crates/bevy_render/src/lib.rs"
sed -n '415,425p' "$checkout/crates/bevy_render/src/lib.rs"
