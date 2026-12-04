#!/bin/bash
# C-69: which top-level `exclude` entries Deno accepts, and what each accepted
# entry excludes. Needs `deno` on PATH (pinned 2.9.8). Each pattern runs with
# a fresh DENO_DIR beside a valid entry, so a rejected entry shows the
# whole configuration failing.
set -u
deno --version | head -1
d=$(mktemp -d)
cd "$d" || exit 1
mkdir -p pkg/chapter pkg/ch/ter pkg/x pkg/deep/x
for f in pkg/chapter/main.ts pkg/ch/ter/main.ts pkg/x/main.ts pkg/deep/x/main.ts keep.ts other.ts; do
  echo "export const v = \"$f\";" > "$f"
done
patterns=(
  'pkg/ch**ter' 'pkg/**ter' 'pkg/ch**' '**ter' 'pkg/a**/b' 'pkg/***' 'pkg/***/main.ts'
  'pkg/**' '**' '**/main.ts' 'pkg/**/main.ts' 'pkg/**/**/main.ts' 'pkg/x/**' '**/x'
  'pkg/*' '*' 'pkg/ch*ter' 'pkg/ch*/main.ts' 'pkg/ch?pter' '?' 'pkg/?/main.ts'
  'pkg/[c]hapter' 'pkg/{chapter,x}' 'pkg/!x' 'pkg\x' 'pkg/%78' 'pkg/#x'
  'pkg/x' './pkg/x' 'pkg/x/' 'pkg//x' 'pkg/./x' 'pkg/../pkg/x' '/pkg/x' ''
  'pkg/[abc' 'pkg/{a,b' 'pkg/a]' 'pkg/}' 'pkg/[**]' 'pkg/{**}' 'pkg/[a]**' 'pkg/**/' '**/' './**'
  'pkg/**/*' 'pkg/\\**' '!pkg/x/**' '!pkg/ch**ter' 'pkg/ch**ter/' './pkg/ch**ter'
)
for p in "${patterns[@]}"; do
  json=$(printf '%s' "$p" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')
  printf '{ "exclude": [%s, "keep.ts"] }\n' "$json" > deno.json
  out=$(DENO_DIR=$(mktemp -d) NO_COLOR=1 deno check --no-lock 2>&1)
  code=$?
  if echo "$out" | grep -q 'Invalid exclude'; then result="rejected (Invalid exclude config)"
  else result="discovered: $(echo "$out" | sed -nE 's/^Check //p' | sort | tr '\n' ' ')"; fi
  printf '%-24s exit=%s %s\n' "$json" "$code" "$result"
done
cd / && rm -rf "$d"
