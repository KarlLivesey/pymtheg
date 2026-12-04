#!/bin/bash
# C-82 controls: small Deno workspaces that vary one configuration choice
# each. Every fixture is indexed by Pymtheg (source only) and resolved by
# the pinned Deno binary, then compared by oracle.mjs.
# Usage: controls.sh <pymtheg checkout with dist> <deno binary> <out dir>
set -u
tree=$(readlink -f "$1") deno=$(readlink -f "$2") out=$3
mkdir -p "$out"; out=$(readlink -f "$out")
export DENO_NO_UPDATE_CHECK=1 NO_COLOR=1
ts="$tree/node_modules/typescript/lib/typescript.js"

# Writes the common layout, then applies the case's overrides.
base() {
  local d=$1
  rm -rf "$d"; mkdir -p "$d/packages/lib/src" "$d/packages/app/src" "$d/node_modules"
  echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "manual" }' > "$d/deno.json"
  echo '{ "name": "root", "private": true, "type": "module", "devDependencies": { "lib": "workspace:*" } }' > "$d/package.json"
  echo '{ "name": "lib", "type": "module", "exports": { ".": "./src/index.ts", "./*": "./src/*.ts", "./internal/*": null } }' > "$d/packages/lib/package.json"
  echo 'export function index() { return "lib"; }' > "$d/packages/lib/src/index.ts"
  echo 'export function sub() { return "sub"; }' > "$d/packages/lib/src/sub.ts"
  mkdir -p "$d/packages/lib/src/internal"
  echo 'export function hidden() { return "hidden"; }' > "$d/packages/lib/src/internal/hidden.ts"
  echo '{ "name": "app", "type": "module", "exports": { ".": "./src/main.ts", "./*": "./src/*.ts" } }' > "$d/packages/app/package.json"
  echo 'export function other() { return "other"; }' > "$d/other.ts"
  echo '{ "compilerOptions": { "module": "esnext", "moduleResolution": "bundler", "strict": true }, "include": ["packages", "other.ts"] }' > "$d/tsconfig.json"
  ln -s ../packages/lib "$d/node_modules/lib"
  cat > "$d/packages/app/src/main.ts" <<'EOF'
import { index } from "lib";
import { sub } from "lib/sub";
import { hidden } from "lib/internal/hidden";
import { helper } from "app/helper";
index(); sub(); hidden(); helper();
EOF
  echo 'export function helper() { return "self"; }' > "$d/packages/app/src/helper.ts"
}

run_case() {
  local name=$1
  if [ -n "${ONLY:-}" ] && ! [[ " $ONLY " == *" $name "* ]]; then return; fi
  local d="$out/$name"
  ( cd "$d" && rm -rf .pymtheg && HOME="$out/home" node "$tree/dist/cli/main.js" init . --name "$name" --format json > /dev/null 2>&1 &&
    HOME="$out/home" node "$tree/dist/cli/main.js" graph index --root . --json > "$out/$name.index.json" 2>/dev/null )
  echo 'import "./packages/app/src/main.ts";' > "$d/__c82_probe.ts"
  ( cd "$d" && DENO_DIR="$out/deno-dir" unshare --user --map-root-user --net -- "$deno" info --json --no-lock __c82_probe.ts > "$out/$name.deno.json" 2> "$out/$name.deno.err" )
  cp "$out/$name.deno.json" "$out/$name.deno-offline.json"
  rm -f "$d/__c82_probe.ts"
  node "$tree/evidence/c-82/oracle.mjs" "$d" "$d/.pymtheg/rebuildable/graph.sqlite" "$ts" packages/app/ \
    "$out/$name.deno.json" "$out/$name.deno-offline.json" "" "$out/$name.result.json" > /dev/null
  node -e '
    const r = require(process.argv[1]);
    for (const row of r.rows) console.log([process.argv[2], row.specifier, "deno=" + (row.deno.code ?? row.deno.type),
      "tsc=" + row.compiler.answer, "rule=" + row.captured.rule + (row.captured.answer ? ":" + row.captured.answer : ""), row.verdict].join(" | "));
  ' "$out/$name.result.json" "$name"
}

mkdir -p "$out/home"
"$deno" --version | head -1
base "$out/baseline"; run_case baseline
base "$out/undeclared"; echo '{ "name": "root", "private": true, "type": "module" }' > "$out/undeclared/package.json"; run_case undeclared
base "$out/app-declares"; echo '{ "name": "root", "private": true, "type": "module" }' > "$out/app-declares/package.json"
  echo '{ "name": "app", "type": "module", "dependencies": { "lib": "workspace:*" }, "exports": { ".": "./src/main.ts", "./*": "./src/*.ts" } }' > "$out/app-declares/packages/app/package.json"; run_case app-declares
base "$out/import-map"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "manual", "imports": { "lib/sub": "./other.ts" } }' > "$out/import-map/deno.json"; run_case import-map
base "$out/scoped"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "manual", "scopes": { "./packages/app/": { "lib/sub": "./other.ts" } } }' > "$out/scoped/deno.json"; run_case scoped
base "$out/conditions"; echo '{ "name": "lib", "type": "module", "exports": { ".": { "deno": "./src/sub.ts", "types": "./src/index.ts", "default": "./src/index.ts" }, "./*": "./src/*.ts" } }' > "$out/conditions/packages/lib/package.json"; run_case conditions
base "$out/not-member"; echo '{ "workspace": ["./packages/app"], "nodeModulesDir": "manual" }' > "$out/not-member/deno.json"; run_case not-member
base "$out/no-workspace"; echo '{ "nodeModulesDir": "manual" }' > "$out/no-workspace/deno.json"; run_case no-workspace
base "$out/modules-none"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "none" }' > "$out/modules-none/deno.json"; run_case modules-none
base "$out/modules-auto"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "auto" }' > "$out/modules-auto/deno.json"; run_case modules-auto
base "$out/missing-target"; rm "$out/missing-target/packages/lib/src/sub.ts"; run_case missing-target
base "$out/unavailable"; echo '{ "name": "root", "private": true, "type": "module", "devDependencies": { "lib": "workspace:*", "absent-pkg": "1.0.0" } }' > "$out/unavailable/package.json"
  printf 'import { x } from "absent-pkg";\nx();\n' > "$out/unavailable/packages/app/src/extra.ts"; echo 'import "./extra.ts";' >> "$out/unavailable/packages/app/src/main.ts"; run_case unavailable
base "$out/excluded-member"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "manual", "exclude": ["packages/lib"] }' > "$out/excluded-member/deno.json"; run_case excluded-member
base "$out/excluded-member-declared"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "manual", "exclude": ["packages/lib/"] }' > "$out/excluded-member-declared/deno.json"
  echo '{ "name": "app", "type": "module", "dependencies": { "lib": "workspace:*" }, "exports": { ".": "./src/main.ts", "./*": "./src/*.ts" } }' > "$out/excluded-member-declared/packages/app/package.json"; run_case excluded-member-declared
base "$out/undeclared-no-link"; echo '{ "name": "root", "private": true, "type": "module" }' > "$out/undeclared-no-link/package.json"; rm "$out/undeclared-no-link/node_modules/lib"; run_case undeclared-no-link
base "$out/member-file-excluded"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "manual", "exclude": ["packages/lib/src/sub.ts"] }' > "$out/member-file-excluded/deno.json"; run_case member-file-excluded
base "$out/self-no-exports"; echo '{ "name": "app", "type": "module" }' > "$out/self-no-exports/packages/app/package.json"; run_case self-no-exports
base "$out/self-nested"; mkdir -p "$out/self-nested/packages/app/src/deep"; printf 'import { helper } from "app/helper";\nhelper();\n' > "$out/self-nested/packages/app/src/deep/x.ts"; echo 'import "./deep/x.ts";' >> "$out/self-nested/packages/app/src/main.ts"; run_case self-nested
base "$out/self-conditional"; echo '{ "name": "app", "type": "module", "exports": { "./*": { "deno": "./src/*.ts", "default": "./src/*.ts" } } }' > "$out/self-conditional/packages/app/package.json"; run_case self-conditional
base "$out/declared-no-link"; rm "$out/declared-no-link/node_modules/lib"; run_case declared-no-link
base "$out/modules-none-no-link"; rm "$out/modules-none-no-link/node_modules/lib"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "none" }' > "$out/modules-none-no-link/deno.json"; run_case modules-none-no-link
base "$out/modules-auto-no-link"; rm "$out/modules-auto-no-link/node_modules/lib"; echo '{ "workspace": ["./packages/*"], "nodeModulesDir": "auto" }' > "$out/modules-auto-no-link/deno.json"; run_case modules-auto-no-link
base "$out/no-node-modules-setting"; rm "$out/no-node-modules-setting/node_modules/lib"; echo '{ "workspace": ["./packages/*"] }' > "$out/no-node-modules-setting/deno.json"; run_case no-node-modules-setting
