#!/bin/bash
# Compare Deno 2.9.8 providers for a scoped bare package self-reference.
# Usage: package-provider-controls.sh DENO SCRATCH
set -euo pipefail
deno=$(realpath "$1")
stage=$(mktemp -d "$2/deno-provider-XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
export DENO_DIR="$stage/cache" DENO_NO_UPDATE_CHECK=1 NO_COLOR=1

provider() {
  mkdir -p "$1"
  cat > "$1/deno.json" <<'JSON'
{"name":"@trial/kit","version":"1.0.0","exports":{".":"./runtime.ts","./helper":"./runtime.ts"}}
JSON
  printf '%s\n' 'export function helper() { return "deno"; }' > "$1/runtime.ts"
}
provider "$stage/external"

"$deno" --version | head -1
for mode in npm-only same-config alternate-config workspace-member local-link local-patch patch-with-empty-links links-with-empty-patch empty-patch empty-links-and-patch malformed-patch named-no-exports unrelated-name; do
  root="$stage/$mode"
  mkdir "$root"
  printf '%s\n' '{"nodeModulesDir":"manual"}' > "$root/deno.json"
  printf '%s\n' '{"name":"@trial/kit","exports":{"./helper":"./package.ts"}}' > "$root/package.json"
  printf '%s\n' 'export function helper() { return "package"; }' > "$root/package.ts"
  printf '%s\n' 'import { helper } from "@trial/kit/helper"; console.log(helper());' > "$root/main.ts"
  flags=()
  case "$mode" in
    same-config)
      provider "$root";;
    alternate-config)
      cp "$stage/external/deno.json" "$root/deno.jsonc"
      cp "$stage/external/runtime.ts" "$root/runtime.ts"
      flags+=(--config deno.jsonc);;
    workspace-member)
      printf '%s\n' '{"workspace":["./provider"],"nodeModulesDir":"manual"}' > "$root/deno.json"
      provider "$root/provider";;
    local-link)
      printf '%s\n' '{"links":["../external"],"nodeModulesDir":"manual"}' > "$root/deno.json";;
    local-patch)
      # Deprecated alias of links.
      printf '%s\n' '{"patch":["../external"],"nodeModulesDir":"manual"}' > "$root/deno.json";;
    patch-with-empty-links)
      printf '%s\n' '{"links":[],"patch":["../external"],"nodeModulesDir":"manual"}' > "$root/deno.json";;
    links-with-empty-patch)
      printf '%s\n' '{"links":["../external"],"patch":[],"nodeModulesDir":"manual"}' > "$root/deno.json";;
    empty-patch)
      printf '%s\n' '{"patch":[],"nodeModulesDir":"manual"}' > "$root/deno.json";;
    empty-links-and-patch)
      printf '%s\n' '{"links":[],"patch":[],"nodeModulesDir":"manual"}' > "$root/deno.json";;
    malformed-patch)
      printf '%s\n' '{"patch":"../external","nodeModulesDir":"manual"}' > "$root/deno.json";;
    named-no-exports)
      printf '%s\n' '{"name":"@trial/kit","version":"1.0.0","nodeModulesDir":"manual"}' > "$root/deno.json";;
    unrelated-name)
      printf '%s\n' '{"name":"@trial/unrelated","exports":"./package.ts","nodeModulesDir":"manual"}' > "$root/deno.json";;
  esac
  answer=$(cd "$root" && "$deno" run --no-lock --cached-only "${flags[@]}" main.ts 2>/dev/null | tail -n 1 || true)
  [ -n "$answer" ] || answer=error
  printf '%s %s\n' "$mode" "$answer"
  case "$mode" in
    # With "links" present, Deno ignores the deprecated "patch".
    npm-only|named-no-exports|unrelated-name|empty-patch|empty-links-and-patch|patch-with-empty-links) test "$answer" = package;;
    malformed-patch) test "$answer" = error;;
    *) test "$answer" = deno;;
  esac
done
