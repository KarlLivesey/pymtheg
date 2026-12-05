# Usage: bash sweep-rust.sh OUT_DIR — the 19 Rust pins of sweep/repos.json (not swc), source-only, this tree's build.
set -u
out=$1
mkdir -p "$out"
OUT="$out" node -e 'const r=require("./sweep/repos.json");const a=Array.isArray(r)?r:(r.repositories||r.pins);require("fs").writeFileSync(process.env.OUT+"/subset.json",JSON.stringify(a.filter(p=>p.language==="rust"&&p.id!=="swc-project/swc"),null,1))'
node scripts/sweep/run.mjs --manifest "$out/subset.json" --local-build . --scratch "$out" --output "$out/run.json" --parallel 5 > "$out/run.log" 2>&1
mkdir -p "$out/meta/node_modules"; ln -sfn "$PWD" "$out/meta/node_modules/pymtheg"; ln -sfn "$PWD/node_modules/typescript" "$out/meta/node_modules/typescript"
node scripts/sweep/coverage-export.mjs --results "$out/run.json" --scratch "$out" --output "$out/coverage.json" --metadata-root "$out/meta/node_modules/pymtheg" > "$out/export.log" 2>&1
echo done > "$out/DONE"
