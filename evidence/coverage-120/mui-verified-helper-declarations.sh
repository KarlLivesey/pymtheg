#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Usage: bash mui-verified-helper-declarations.sh BUILD INSTALLED_CHECKOUT NEW_SCRATCH
set -euo pipefail
unset NODE_OPTIONS
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0

build=$(realpath "${1:?compiled product directory}")
installed=$(realpath "${2:?exact installed checkout}")
scratch=$(realpath -m "${3:?new directory under the dev-server scratch root}")
[[ "$scratch" == "$(realpath "${PYM_SCRATCH:?}")/"* && ! -e "$scratch" ]]
pin=63c1adaf0e2713bf772f07356c568441f310ad46
integrity=sha512-Ay6HdEKZJAeGs6KKJ/ezCK5ssjFmkvUiR0TEGv/B1abyjLWrQ2RU+M507Ppk0NikhvVFhlEFC1/rHfCiYqSUcw==
test "$(git -C "$installed" rev-parse HEAD)" = "$pin"
git -C "$installed" diff --quiet HEAD
git -C "$installed" show HEAD:pnpm-lock.yaml | awk -v integrity="$integrity" '
  /@babel\/runtime@8\.1\.2.*:$/ { if (getline && index($0, "integrity: " integrity "}")) found++ }
  END { exit found != 1 }
'

mkdir -p "$scratch"/{registry,config,cache,tmp}
package=$(node --input-type=module - "$installed" <<'JS'
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname, relative } from "node:path";
const root = process.argv[2];
const require = createRequire(join(root, "packages/mui-icons-material/package.json"));
const modules = ["interopRequireDefault", "interopRequireWildcard"].map((name) =>
  dirname(realpathSync(require.resolve(`@babel/runtime/helpers/${name}`))));
assert.equal(modules[0], modules[1]);
const path = relative(root, dirname(modules[0]));
assert.match(path, /^node_modules\/\.pnpm\/@babel\+runtime@8\.1\.2\/node_modules\/@babel\/runtime$/);
console.log(path);
JS
)
(
  cd "$scratch/registry"
  npm pack @babel/runtime@8.1.2 --ignore-scripts --json \
    --registry=https://registry.npmjs.org --cache "$scratch/registry/cache" \
    >pack.json 2>pack.log
  jq -e --arg integrity "$integrity" 'length == 1 and .[0].integrity == $integrity' pack.json >/dev/null
  archive=$(jq -er '.[0].filename' pack.json)
  actual="sha512-$(openssl dgst -sha512 -binary "$archive" | openssl base64 -A)"
  test "$actual" = "$integrity"
  for file in package.json helpers/interopRequire{Default,Wildcard}.js; do
    tar -xOf "$archive" "package/$file" | cmp - "$installed/$package/$file"
  done
)
cp -a --reflink=auto "$installed/$package" "$scratch/runtime"
for name in interopRequireDefault interopRequireWildcard; do
  source="$scratch/runtime/helpers/$name.js"
  test ! -e "$scratch/runtime/helpers/$name.d.ts"
  grep -qFx "module.exports = _$name, module.exports.__esModule = true, module.exports[\"default\"] = module.exports;" "$source"
done
node "$build/node_modules/typescript/bin/tsc" --allowJs --declaration \
  --emitDeclarationOnly --skipLibCheck --module nodenext --target es2022 \
  --outDir "$scratch/emitted" "$scratch/runtime/helpers/interopRequire"{Default,Wildcard}.js
node --input-type=module - "$scratch" <<'JS'
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const scratch = process.argv[2];
for (const name of ["interopRequireDefault", "interopRequireWildcard"]) {
  const declaration = readFileSync(join(scratch, "emitted", `${name}.d.ts`), "utf8");
  const alias = "export { __esModule, exports as default };";
  const oldNamespace = `declare namespace exports {\n    ${alias}\n}\n`;
  assert.ok(declaration.endsWith(oldNamespace));
  const primary = declaration.slice(0, -oldNamespace.length);
  assert.equal(primary.split(alias).length, 2);
  writeFileSync(join(scratch, "runtime", "helpers", `${name}.d.ts`),
    primary.replace(alias, `export { __esModule, _${name} as default };`), { flag: "wx" });
}
JS
cat >"$scratch/verify.cts" <<'CTS'
import direct = require("./runtime/helpers/interopRequireDefault");
import wildcard = require("./runtime/helpers/interopRequireWildcard");
direct({});
direct.default({});
wildcard({}, true);
wildcard.default({}, true);
CTS
node "$build/node_modules/typescript/bin/tsc" --noEmit --strict --skipLibCheck \
  --module nodenext --target es2022 "$scratch/verify.cts"
(cd "$scratch/runtime" && sha256sum helpers/interopRequire{Default,Wildcard}.{js,d.ts}) >"$scratch/helper-digests"

checkout="$scratch/checkout"
git -c core.hooksPath=/dev/null clone --quiet --no-local --no-hardlinks \
  --no-checkout --no-recurse-submodules "$installed" "$checkout"
git -C "$checkout" -c core.hooksPath=/dev/null checkout --quiet --detach "$pin"
find "$installed" -type d -name node_modules -prune -print0 |
  while IFS= read -r -d '' directory; do
    printf '%s\0' "${directory#"$installed"/}"
  done >"$scratch/package-roots"
export PYMTHEG_CONFIG_HOME="$scratch/config" PYMTHEG_CACHE_HOME="$scratch/cache"
export TMPDIR="$scratch/tmp"
timeout --signal=INT --kill-after=30s 3600s unshare -Urnm --propagation private bash -eu -c '
  while IFS= read -r -d "" root; do
    mkdir -p "$2/checkout/$root"
    mount --bind "$1/$root" "$2/checkout/$root"
    mount -o remount,bind,ro "$2/checkout/$root"
  done <"$2/package-roots"
  mount --bind "$2/runtime" "$2/checkout/$4"
  mount -o remount,bind,ro "$2/checkout/$4"
  cd "$2/checkout"
  node "$3/dist/cli/main.js" init . --name mui/material-ui --format json >"$2/init.out" 2>"$2/init.err"
  for mode in cold warm; do
    status=0
    node "$3/dist/cli/main.js" graph index --json >"$2/$mode.out" 2>"$2/$mode.err" || status=$?
    printf "%s\n" "$status" >"$2/$mode.exit"
    test "$status" = 0 || test "$status" = 2
  done
' _ "$installed" "$scratch" "$build" "$package"
git -C "$checkout" diff --quiet HEAD
for mode in cold warm; do
  jq -c --arg mode "$mode" '{mode:$mode,status,counts,index:(.sync.report|{analyzed,unchanged,failedCount,partialCount})}' "$scratch/$mode.out"
done
