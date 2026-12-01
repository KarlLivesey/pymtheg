#!/usr/bin/env bash
# C-99: Deno 2.9.8 manual node_modules lookup against a three-valued
# presence prototype and the current dependency reader.
# Usage: presence-controls.sh DENO DIST SCRATCH
set -uo pipefail
deno=$(realpath "$1")
dist=$(realpath "$2")
here=$(dirname "$(realpath "$0")")
stage=$(mktemp -d "$3/c99-presence-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
export DENO_DIR="$stage/cache" DENO_NO_UPDATE_CHECK=1 NO_COLOR=1

provider() {
  mkdir -p "$1"
  printf '%s\n' '{"name":"@trial/kit","exports":{"./helper":"./index.ts"}}' > "$1/package.json"
  printf 'export function helper() { return "%s"; }\n' "$2" > "$1/index.ts"
}
provider "$stage/outside" external
"$deno" --version | head -1

# Common layout: a workspace app importing @trial/kit/helper, a root link to
# libs/root, and providers in libs/. Each case then changes one thing.
setup() {
  root="$stage/$1"
  mkdir -p "$root/packages/app/node_modules/@trial" "$root/node_modules/@trial"
  printf '%s\n' '{"workspace":["./packages/app"],"nodeModulesDir":"manual"}' > "$root/deno.json"
  printf '%s\n' '{"name":"root","private":true}' > "$root/package.json"
  printf '%s\n' '{"name":"@trial/app"}' > "$root/packages/app/package.json"
  printf '%s\n' 'import { helper } from "@trial/kit/helper"; console.log(helper());' > "$root/packages/app/main.ts"
  for p in root closer lexical; do provider "$root/libs/$p" "$p"; done
  ln -s ../../libs/root "$root/node_modules/@trial/kit"
  close="$root/packages/app/node_modules/@trial/kit"
}

run_case() {
  local name=$1
  local answer
  answer=$(cd "$root" && unshare --user --map-root-user --net -- "$deno" run --no-lock --cached-only packages/app/main.ts 2>&1 | grep -v '^\s*at ' | head -n 1 | sed -E "s|$stage[^ \"']*|<stage>|g; s|file://[^ \"']*|<file>|g; s/\x1b\[[0-9;]*m//g" | cut -c1-110)
  node --input-type=module - "$dist" "$here" "$root" "$name" "$answer" <<'JS'
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
const [dist, here, rootArg, name, deno] = process.argv.slice(2);
const root = realpathSync(rootArg);
const { DependencyInputs } = await import(pathToFileURL(join(dist, "graph/dependency-inputs.js")));
const { selectProvider } = await import(pathToFileURL(join(here, "presence-prototype.mjs")));
const inputs = new DependencyInputs(root, "typescript");
const current = {
  closer: inputs.realpath("packages/app/node_modules/@trial/kit") ?? null,
  root: inputs.realpath("node_modules/@trial/kit") ?? null,
};
const proof = selectProvider(root, "packages/app", "@trial/kit");
const verdict = proof.state === "present" ? `present ${proof.provider}` : `${proof.state} ${proof.reason ?? ""}`.trim();
console.log([name.padEnd(28), `deno=${deno}`.padEnd(48), `prototype=${verdict}`.padEnd(48),
  `current closer=${current.closer} root=${current.root}`, `trace=${proof.trace.length}`].join(" | "));
JS
}

# Lookup order and candidate states.
setup root-only; run_case root-only
setup closer-link; ln -s ../../../../libs/closer "$close"; run_case closer-link
setup closer-directory; rm -rf "$close"; cp -r "$root/libs/closer" "$close"; run_case closer-directory
setup closer-escaped; ln -s "$stage/outside" "$close"; run_case closer-escaped
setup closer-dangling; ln -s ../../../../libs/missing "$close"; run_case closer-dangling
setup closer-file; printf 'x\n' > "$close"; run_case closer-file
setup closer-no-manifest; mkdir -p "$close"; printf 'export function helper() { return "bare"; }\n' > "$close/index.ts"; run_case closer-no-manifest
setup scope-link; rm -rf "$root/packages/app/node_modules/@trial"; mkdir -p "$root/vendor/scope"; ln -s ../../libs/closer "$root/vendor/scope/kit"; ln -s ../../../vendor/scope "$root/packages/app/node_modules/@trial"; run_case scope-link
setup node-modules-escaped; rm -rf "$root/packages/app/node_modules"; mkdir -p "$stage/nm-outside/@trial"; ln -s "$stage/outside" "$stage/nm-outside/@trial/kit"; ln -s "$stage/nm-outside" "$root/packages/app/node_modules"; run_case node-modules-escaped
setup closer-loop; ln -s kit2 "$close"; ln -s kit "$root/packages/app/node_modules/@trial/kit2"; run_case closer-loop
# A parent segment after a symlinked component: physical, not lexical.
setup parent-after-symlink; rm "$root/node_modules/@trial/kit"; mkdir -p "$root/libs/deep/inner"; provider "$root/libs/deep/root" physical
  ln -s deep/inner "$root/libs/sym"; ln -s ../../libs/sym/../root "$root/node_modules/@trial/kit"; run_case parent-after-symlink
setup parent-after-directory; rm "$root/node_modules/@trial/kit"; mkdir -p "$root/libs/plain"; ln -s ../../libs/plain/../root "$root/node_modules/@trial/kit"; run_case parent-after-directory
setup parent-after-missing; rm "$root/node_modules/@trial/kit"; ln -s ../../libs/missing/../root "$root/node_modules/@trial/kit"; run_case parent-after-missing
# Mode and precedence.
setup mode-unset; printf '%s\n' '{"workspace":["./packages/app"]}' > "$root/deno.json"; run_case mode-unset
setup mode-unset-no-link; printf '%s\n' '{"workspace":["./packages/app"]}' > "$root/deno.json"; rm "$root/node_modules/@trial/kit"; run_case mode-unset-no-link
setup mode-auto; printf '%s\n' '{"workspace":["./packages/app"],"nodeModulesDir":"auto"}' > "$root/deno.json"; run_case mode-auto
setup npm-member-vs-link; printf '%s\n' '{"workspace":["./packages/app","./packages/kit"],"nodeModulesDir":"manual"}' > "$root/deno.json"; provider "$root/packages/kit" member; run_case npm-member-vs-link
setup deno-member-vs-link; printf '%s\n' '{"workspace":["./packages/app","./packages/kit"],"nodeModulesDir":"manual"}' > "$root/deno.json"
  mkdir -p "$root/packages/kit"; printf '%s\n' '{"name":"@trial/kit","exports":{"./helper":"./index.ts"}}' > "$root/packages/kit/deno.json"; printf 'export function helper() { return "deno-member"; }\n' > "$root/packages/kit/index.ts"; run_case deno-member-vs-link
setup deno-member-vs-closer; printf '%s\n' '{"workspace":["./packages/app","./packages/kit"],"nodeModulesDir":"manual"}' > "$root/deno.json"
  mkdir -p "$root/packages/kit"; printf '%s\n' '{"name":"@trial/kit","exports":{"./helper":"./index.ts"}}' > "$root/packages/kit/deno.json"; printf 'export function helper() { return "deno-member"; }\n' > "$root/packages/kit/index.ts"; ln -s ../../../../libs/closer "$close"; run_case deno-member-vs-closer
setup import-map-vs-link; printf '%s\n' '{"workspace":["./packages/app"],"nodeModulesDir":"manual","imports":{"@trial/kit/helper":"./libs/lexical/index.ts"}}' > "$root/deno.json"; run_case import-map-vs-link
setup member-import-map; printf '%s\n' '{"imports":{"@trial/kit/helper":"../../libs/lexical/index.ts"}}' > "$root/packages/app/deno.json"; run_case member-import-map
setup mode-unset-no-package-json; printf '%s\n' '{"workspace":["./packages/app"]}' > "$root/deno.json"; rm "$root/package.json"; run_case mode-unset-no-package-json
setup mode-manual-no-package-json; rm "$root/package.json"; run_case mode-manual-no-package-json
setup mode-none; printf '%s\n' '{"workspace":["./packages/app"],"nodeModulesDir":"none"}' > "$root/deno.json"; run_case mode-none
setup mode-legacy-true; printf '%s\n' '{"workspace":["./packages/app"],"nodeModulesDir":true}' > "$root/deno.json"; run_case mode-legacy-true
setup deno-member-other-name; printf '%s\n' '{"workspace":["./packages/app","./packages/kit"],"nodeModulesDir":"manual"}' > "$root/deno.json"
  mkdir -p "$root/packages/kit"; printf '%s\n' '{"name":"@trial/other","exports":{"./helper":"./index.ts"}}' > "$root/packages/kit/deno.json"; printf 'export function helper() { return "deno-member"; }\n' > "$root/packages/kit/index.ts"; run_case deno-member-other-name
setup deno-config-outside-workspace; mkdir -p "$root/packages/kit"; printf '%s\n' '{"name":"@trial/kit","exports":{"./helper":"./index.ts"}}' > "$root/packages/kit/deno.json"; printf 'export function helper() { return "deno-member"; }\n' > "$root/packages/kit/index.ts"; run_case deno-config-outside-workspace
setup no-workspace-key; printf '%s\n' '{"nodeModulesDir":"manual"}' > "$root/deno.json"; run_case no-workspace-key
