#!/bin/bash
# C-69: what Deno does with a file its config excludes. Needs `deno` on PATH.
set -u
d=$(mktemp -d)
cd "$d" || exit 1
mkdir -p other pkg src
echo '{ "imports": { "@x/helper": "./other/helper.ts" }, "exclude": ["pkg"] }' > deno.json
echo 'export function helper() { return "deno-map"; }' > other/helper.ts
echo 'export function helper() { return "ts-path"; }' > src/helper.ts
printf 'import { helper } from "@x/helper";\nconsole.log(helper());\n' > pkg/main.ts
printf 'import { helper } from "@y/unmapped";\nconsole.log(helper());\n' > pkg/bare.ts
deno --version | head -1
echo "--- run an excluded file with a mapped import"
deno run --no-lock pkg/main.ts 2>&1 | tail -n 2
echo "--- run an excluded file with an unmapped bare import"
deno run --no-lock pkg/bare.ts 2>&1 | head -n 1
echo "--- deno check discovers files"
deno check --no-lock 2>&1 | tail -n 3
echo "--- deno check names the excluded file"
deno check --no-lock pkg/main.ts 2>&1 | tail -n 3
echo "--- a negated entry discovers the file again"
echo '{ "exclude": ["pkg", "!pkg/main.ts"], "imports": { "@x/helper": "./other/helper.ts" } }' > deno.json
deno check --no-lock 2>&1 | tail -n 3
echo "--- package.json with nodeModulesDir manual resolves an unmapped bare import"
rm -rf "$d"/* && cd "$d" && mkdir -p pkg node_modules/@y/unmapped
echo '{ "nodeModulesDir": "manual", "exclude": ["pkg"] }' > deno.json
echo '{"name":"root","dependencies":{"@y/unmapped":"1.0.0"}}' > package.json
echo '{"name":"@y/unmapped","version":"1.0.0","type":"module","main":"index.js"}' > node_modules/@y/unmapped/package.json
echo 'export function helper() { return "node_modules"; }' > node_modules/@y/unmapped/index.js
printf 'import { helper } from "@y/unmapped";\nconsole.log(helper());\n' > pkg/bare.ts
deno run --no-lock pkg/bare.ts 2>&1 | tail -n 2
cd / && rm -rf "$d"
