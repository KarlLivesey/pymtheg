#!/bin/bash
# C-99 paired 40-pin TypeScript checkpoint on one exact build, default heap.
set -u
R=$(readlink -f ~/pymtheg-dev/runs/c99-40); B=$R/tree; S=$R/scratch/cohort
K=${R%/runs/*}
. ~/pymtheg-dev/tools/env.sh
mkdir -p $S
( while true; do touch "$K" 2>/dev/null; sleep 600; done ) & KEEP=$!
C=$(readlink -f ~/pymtheg-dev/runs/c82-product)/scratch/typescript-cohort
cp $C/pins-39.json $C/compiler.json $S/
cd $B
mode() {
  local m=$1 flag=$2 D=$S/$1
  mkdir -p $D
  node scripts/sweep/run.mjs --scratch $D --manifest $S/pins-39.json --parallel 4 --wall-minutes 60 --local-build $B $flag --output $D/standard.json > $D/standard.log 2>&1
  echo "$m standard exit $?" >> $S/done.txt
  node scripts/sweep/run.mjs --scratch $D --manifest $S/compiler.json --parallel 1 --wall-minutes 120 --local-build $B $flag --output $D/compiler.json > $D/compiler.log 2>&1
  echo "$m compiler exit $?" >> $S/done.txt
  node -e '
    const [a, b, out] = process.argv.slice(1);
    const s = require(a), c = require(b);
    if (s.release.sha256 !== c.release.sha256 || s.mode !== c.mode) throw Error("build or mode mismatch");
    const repos = [...s.repos, ...c.repos].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    require("fs").writeFileSync(out, JSON.stringify({ release: s.release, mode: s.mode, repos }, null, 1) + "\n");
  ' $D/standard.json $D/compiler.json $D/results.json
  node scripts/sweep/coverage-export.mjs --refresh --results $D/results.json --output $D/export.json --scratch $D > $D/export.log 2>&1
  echo "$m export exit $?" >> $S/done.txt
}
mode source-only "" &
mode installed --installed &
wait
kill $KEEP
echo ALL-DONE >> $S/done.txt
