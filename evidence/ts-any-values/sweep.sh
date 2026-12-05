# Usage: bash sweep.sh OUT_DIR — run the TS subset sweep (installed mode) with this tree's build.
set -u
out=$1
mkdir -p "$out"
OUT="$out" node -e 'const r=require("./sweep/repos-120.json");const a=Array.isArray(r)?r:(r.repositories||r.pins);const want=new Set(process.argv.slice(1));const k=Array.isArray(r)?a.filter(p=>want.has(p.id)):{...r,[r.repositories?"repositories":"pins"]:a.filter(p=>want.has(p.id))};require("fs").writeFileSync(process.env.OUT+"/subset.json",JSON.stringify(k,null,1))' mermaid-js/mermaid sveltejs/svelte reduxjs/redux-toolkit trpc/trpc yargs/yargs honojs/hono pmndrs/zustand react-hook-form/react-hook-form floating-ui/floating-ui
node scripts/sweep/run.mjs --manifest "$out/subset.json" --installed --local-build . --scratch "$out" --output "$out/run.json" --parallel 5 > "$out/run.log" 2>&1
mkdir -p "$out/meta/node_modules"; ln -sfn "$PWD" "$out/meta/node_modules/pymtheg"; ln -sfn "$PWD/node_modules/typescript" "$out/meta/node_modules/typescript"
node scripts/sweep/coverage-export.mjs --results "$out/run.json" --scratch "$out" --output "$out/coverage.json" --metadata-root "$out/meta/node_modules/pymtheg" > "$out/export.log" 2>&1
echo done > "$out/DONE"
