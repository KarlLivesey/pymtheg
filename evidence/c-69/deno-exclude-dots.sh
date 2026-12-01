#!/bin/bash
# C-69: Deno 2.9.8 exclusion of dot files and directories, trailing slashes
# and unusual entries. Each pattern runs beside a valid "keep.ts" entry with
# a fresh DENO_DIR. Needs `deno` on PATH.
set -u
deno --version | head -1
d=$(mktemp -d)
cd "$d" || exit 1
files=(
  pkg/main.ts pkg/.setup.ts pkg/a.b.ts pkg/chapter/main.ts
  pkg/.hidden/main.ts pkg/.hidden/deep/main.ts pkg/sub/.cache/main.ts
  .top/main.ts other.ts keep.ts
)
for f in "${files[@]}"; do mkdir -p "$(dirname "$f")"; echo "export const v = \"$f\";" > "$f"; done
patterns=(
  'pkg/*.ts' 'pkg/.*.ts' 'pkg/?setup.ts' 'pkg/.?etup.ts' 'pkg/a*.ts' 'pkg/*.b.ts'
  'pkg/*' 'pkg/*/main.ts' 'pkg/**' 'pkg/**/main.ts' '**/main.ts' '**' '*'
  '**/.hidden' 'pkg/.hidden' 'pkg/.hidden/**' '**/.cache/' 'pkg/**/.cache'
  'pkg' 'pkg/' 'pkg/chapter/*.ts/' 'pkg/chapter/*.ts//' 'pkg/chapter//' 'pkg/chapter/'
  'https://' 'http://x' 'file:///pkg' 'pkg/chapter:x' 'pkg/ chapter' 'pkg/chapter ' 'pkg/ch apter'
  '.top' '.top/' './.top' '**/.top/**'
  'pkg/*/*' 'pkg/*/' 'pkg/?' 'pkg/**/*' 'pkg/**/*.ts' '*/main.ts' '*.ts'
)
for p in "${patterns[@]}"; do
  json=$(printf '%s' "$p" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))')
  # The valid sibling shows whether an invalid entry disables the whole list.
  printf '{ "exclude": [%s, "keep.ts"] }\n' "$json" > deno.json
  out=$(DENO_DIR=$(mktemp -d) NO_COLOR=1 deno check --no-lock 2>&1)
  code=$?
  if echo "$out" | grep -q 'Invalid exclude'; then result="rejected (Invalid exclude config)"
  elif [ $code -ne 0 ]; then result="failed: $(echo "$out" | grep -m1 -i error | cut -c1-100)"
  else result="discovered: $(echo "$out" | sed -nE 's/^Check //p' | sort | tr '\n' ' ')"; fi
  printf '%-24s exit=%s %s\n' "$json" "$code" "$result"
done
cd / && rm -rf "$d"
