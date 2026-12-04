#!/bin/bash
# C-69 review controls: scopes, workspace members and `?` globs under Deno.
# Needs `deno` on PATH (pinned 2.9.8). Each case prints what Deno runs or
# discovers; the paired positive control shows the rule is not vacuous.
set -u
deno --version | head -1
base=$(mktemp -d)
fixture() {
  d=$base/$1; mkdir -p "$d/pkg/legacy" "$d/other"
  echo 'export function helper() { return "other"; }' > "$d/other/helper.ts"
  echo 'export function helper() { return "pkg"; }' > "$d/pkg/helper.ts"
  echo "$d"
}
run() { (cd "$1" && NO_COLOR=1 deno run --no-lock --no-config "${@:3}" 2>&1 | head -n 1); }
check() { (cd "$1" && NO_COLOR=1 deno check --no-lock 2>&1 | sed -E 's/^Check //' | sort | tr '\n' ' '); echo; }

echo "=== 1. scopes that apply to an excluded file"
for scope in '/' 'file:///' './pkg/' './other/' 'https://example.test/'; do
  d=$(fixture "scope-${#scope}-$RANDOM")
  printf '{ "imports": {}, "scopes": { "%s": { "@trial/helper": "./other/helper.ts" } }, "exclude": ["pkg"] }\n' "$scope" > "$d/deno.json"
  printf 'import { helper } from "@trial/helper";\nconsole.log(helper());\n' > "$d/pkg/main.ts"
  printf '%-22s run pkg/main.ts: ' "$scope"
  (cd "$d" && NO_COLOR=1 deno run --no-lock pkg/main.ts 2>&1 | head -n 1)
done

echo "=== 2. a workspace member's exclusion and the root map"
for mapped in yes no; do
  d=$(fixture "workspace-$mapped")
  if [ $mapped = yes ]; then imports='{ "@trial/helper": "./other/helper.ts" }'; else imports='{ "@trial/other": "./other/helper.ts" }'; fi
  printf '{ "workspace": ["./pkg"], "imports": %s }\n' "$imports" > "$d/deno.json"
  echo '{ "exclude": ["legacy"] }' > "$d/pkg/deno.json"
  printf 'import { helper } from "@trial/helper";\nconsole.log(helper());\n' > "$d/pkg/legacy/main.ts"
  echo 'export const kept = 1;' > "$d/pkg/kept.ts"
  printf 'root maps the name: %-3s discovered: ' $mapped; check "$d"
  printf 'root maps the name: %-3s run pkg/legacy/main.ts: ' $mapped
  (cd "$d" && NO_COLOR=1 deno run --no-lock pkg/legacy/main.ts 2>&1 | head -n 1)
done

echo "=== 3. ? in an exclusion glob matches one code point"
for pattern in 'pkg/??.ts' 'pkg/?.ts'; do
  d=$(fixture "glob-${#pattern}")
  printf '{ "exclude": ["%s"] }\n' "$pattern" > "$d/deno.json"
  echo 'export const a = 1;' > "$d/pkg/ab.ts"
  echo 'export const b = 1;' > "$d/pkg/a.ts"
  echo 'export const c = 1;' > "$d/pkg/😀.ts"
  printf '%-10s discovered: ' "$pattern"; check "$d"
done
rm -rf "$base"
