#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Prepare isolated runtime dependencies; never modify the shared install.
set -euo pipefail
build="$PYM_SCRATCH/profile"
mkdir -p "$build/node_modules"
cp -a dist "$build/"
cp package.json "$build/"
ln -sfn "$PWD/grammars" "$build/grammars"
for dep in "$PWD"/node_modules/* "$PWD"/node_modules/.[!.]*; do
  test -e "$dep" || continue
  name=${dep##*/}
  test "$name" = typescript && continue
  ln -sfn "$dep" "$build/node_modules/$name"
done
cp -a node_modules/typescript "$build/node_modules/"
node evidence/c-76/instrument.mjs "$build/dist/graph/languages/typescript/index.js"
node evidence/c-76/instrument-compiler.mjs "$build/node_modules/typescript/lib/typescript.js"
