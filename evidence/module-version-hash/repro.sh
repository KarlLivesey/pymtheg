set -e
SRC=$PWD
CLI=$SRC/dist/cli/main.js
P=$PYM_SCRATCH/repro
rm -rf "$P"
mkdir -p "$P"
cp -r test/fixtures/graph-rust/Cargo.toml test/fixtures/graph-rust/app test/fixtures/graph-rust/helper "$P/"
step() {
  echo "== $1"
  (cd "$P" && node "$CLI" graph status --no-sync | grep -E "Module rust|Index|stale|current" | head -5)
  (cd "$P" && node "$CLI" graph index --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=JSON.parse(s);const x=r.result??r;console.log(JSON.stringify({sync:x.sync,files:x.files,parsed:x.parsed,reparsed:x.reparsed,reused:x.reused,stats:x.stats,counts:x.counts}).slice(0,600))})')
}
npm run build:core >/dev/null
step "first index"
step "index again, no change"
npm run build:core >/dev/null
step "rebuild with no source change"
F=src/graph/languages/rust/resolve-decide.ts
cp "$F" "$PYM_SCRATCH/keep.ts"
echo "// reproducer: one changed line" >> "$F"
npm run build:core >/dev/null
grep rust dist/graph/languages/source-hashes.json
step "rebuild after one Rust source line changed"
cp "$PYM_SCRATCH/keep.ts" "$F"
npm run build:core >/dev/null
C=src/graph/indexer.ts
cp "$C" "$PYM_SCRATCH/keep-core.ts"
echo "// reproducer: one changed core line" >> "$C"
npm run build:core >/dev/null
step "rebuild after one shared graph core line changed"
cp "$PYM_SCRATCH/keep-core.ts" "$C"
npm run build:core >/dev/null
