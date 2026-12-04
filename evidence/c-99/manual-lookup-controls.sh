#!/usr/bin/env bash
# Usage: manual-lookup-controls.sh DENO DIST SCRATCH
set -euo pipefail
deno=$(realpath "$1")
dist=$(realpath "$2")
stage=$(mktemp -d "$3/deno-manual-lookup-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
export DENO_DIR="$stage/cache" DENO_NO_UPDATE_CHECK=1 NO_COLOR=1

provider() {
  mkdir -p "$1"
  printf '%s\n' '{"name":"@trial/kit","exports":{"./helper":"./index.ts"}}' > "$1/package.json"
  printf 'export function helper() { return "%s"; }\n' "$2" > "$1/index.ts"
}
provider "$stage/outside" external

"$deno" --version | head -1
for mode in root-only closer closer-external dangling; do
  root="$stage/$mode"
  mkdir -p "$root/packages/app/node_modules/@trial" "$root/node_modules/@trial"
  printf '%s\n' '{"workspace":["./packages/app"],"nodeModulesDir":"manual"}' > "$root/deno.json"
  printf '%s\n' '{"name":"@trial/app"}' > "$root/packages/app/package.json"
  printf '%s\n' 'import { helper } from "@trial/kit/helper"; console.log(helper());' > "$root/packages/app/main.ts"
  provider "$root/libs/root" root
  provider "$root/libs/closer" closer
  ln -s ../../libs/root "$root/node_modules/@trial/kit"
  close="$root/packages/app/node_modules/@trial/kit"
  case "$mode" in
    closer) ln -s "$root/libs/closer" "$close";;
    closer-external) ln -s "$stage/outside" "$close";;
    dangling) ln -s "$root/libs/missing" "$close";;
  esac
  deno_answer=$(cd "$root" && "$deno" run --no-lock --cached-only packages/app/main.ts)
  node --input-type=module - "$dist" "$root" "$mode" "$deno_answer" <<'JS'
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [dist, root, mode, deno] = process.argv.slice(2);
const { DependencyInputs } = await import(pathToFileURL(join(dist, "graph/dependency-inputs.js")));
const inputs = new DependencyInputs(root, "typescript");
const closer = inputs.realpath("packages/app/node_modules/@trial/kit") ?? null;
const rootLink = inputs.realpath("node_modules/@trial/kit") ?? null;
assert.equal(deno, { "root-only": "root", closer: "closer", "closer-external": "external", dangling: "root" }[mode]);
assert.equal(closer, mode === "closer" ? "libs/closer" : null);
assert.equal(rootLink, "libs/root");
console.log(JSON.stringify({ mode, deno, closer, rootLink }));
JS
done
