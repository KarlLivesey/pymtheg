#!/usr/bin/env bash
# Usage (dev server): bash measure.sh CHECKOUT SCRATCH
# Detached: fill the shared crate cache for every Rust pin (copies in scratch only), then
# sweep both modes and export/rank them with the rank-rust-2 scripts.
set -u
cd "$1"
. ~/pymtheg-dev/tools/env.sh
export PYM_SCRATCH=$2 TMPDIR=$2
S=$2
k=$(readlink -f "$1/..")
( while true; do touch "$k" "${k%/runs/*}" 2>/dev/null; sleep 300; done ) > /dev/null 2>&1 &
keep=$!
rm -f $S/done.txt
npm ci --no-audit --no-fund > $S/ci.log 2>&1 && npm run build:core >> $S/ci.log 2>&1 || { echo "build failed" > $S/done.txt; kill $keep; exit 1; }
node -e 'const fs=require("fs");fs.writeFileSync(process.argv[1],JSON.stringify(JSON.parse(fs.readFileSync("sweep/repos.json")).filter(p=>p.language==="rust")))' $S/rust.json
node -e 'for(const p of JSON.parse(require("fs").readFileSync(process.argv[1])))console.log(p.id,p.url,p.commit)' $S/rust.json > $S/pins.txt

# 1. Fetch crates for each pin from a private shallow clone.
mkdir -p $S/fetch; : > $S/fetch.txt
du -sh ~/.cargo/registry > $S/cache-before.txt 2>&1
while read id url commit; do
  d=$S/fetch/${id//\//__}
  rm -rf $d; mkdir -p $d
  (cd $d && git init -q --template= && git -c core.hooksPath=/dev/null fetch -q --depth 1 --no-tags --no-recurse-submodules $url $commit && git checkout -q --detach FETCH_HEAD) > $d.git.log 2>&1 || { echo "$id clone-failed" >> $S/fetch.txt; continue; }
  if [ -f $d/Cargo.toml ]; then
    if [ -f $d/Cargo.lock ]; then flag=--locked; else flag=; fi
    (cd $d && cargo fetch $flag) > $d.fetch.log 2>&1
    echo "$id root ${flag:-resolve} exit $? $(grep -m1 -E '^error' $d.fetch.log | cut -c1-200)" >> $S/fetch.txt
  else
    ok=0; bad=0
    for m in $(cd $d && find . -name Cargo.toml -not -path "*/target/*" | sort); do
      md=$d/$(dirname $m)
      if [ -f $md/Cargo.lock ]; then flag=--locked; else flag=; fi
      (cd $md && cargo fetch $flag) >> $d.fetch.log 2>&1 && ok=$((ok+1)) || bad=$((bad+1))
    done
    echo "$id per-manifest ok $ok failed $bad" >> $S/fetch.txt
  fi
done < $S/pins.txt
du -sh ~/.cargo/registry > $S/cache-after.txt 2>&1
echo "fetch done" >> $S/done.txt

# 2. Sweep both modes, export with the ranking dump, rank.
[ -d scripts/sweep-rank ] || node evidence/rank-rust-2/make-rank-export.mjs scripts/sweep scripts/sweep-rank
mkdir -p $S/meta/node_modules
ln -sfn "$PWD" $S/meta/node_modules/pymtheg
ln -sfn "$PWD/node_modules/typescript" $S/meta/node_modules/typescript
run_mode() {
  m=$1; shift
  node scripts/sweep/run.mjs --manifest $S/rust.json --local-build . --output $S/$m-run.json --parallel 4 --scratch $S/$m "$@" > $S/$m-run.log 2>&1
  echo "$m run $?" >> $S/done.txt
  rm -f $S/$m-dump.jsonl
  RANK_DUMP=$S/$m-dump.jsonl node --max-old-space-size=16384 scripts/sweep-rank/coverage-export.mjs --results $S/$m-run.json --output $S/$m-cov.json --scratch $S/$m --metadata-root $S/meta/node_modules/pymtheg > $S/$m-export.log 2>&1
  echo "$m export $?" >> $S/done.txt
  node evidence/rank-rust-2/rank.mjs $S/$m-cov.json $S/$m-dump.jsonl $S/$m-rank.json > $S/$m-rank.log 2>&1
  echo "$m rank $?" >> $S/done.txt
}
run_mode source &
a=$!
run_mode toolchain --rust-toolchain &
b=$!
wait $a $b
echo "all done" >> $S/done.txt
kill $keep
