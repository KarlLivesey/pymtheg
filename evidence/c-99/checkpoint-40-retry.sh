#!/bin/bash
# C-99: separately recorded retry of installed attempts that did not finish
# for environmental reasons, one worker, same exact build.
set -u
R=$(readlink -f ~/pymtheg-dev/runs/c99-40); B=$R/tree; S=$R/scratch/cohort; D=$S/installed-retry
K=${R%/runs/*}
. ~/pymtheg-dev/tools/env.sh
mkdir -p $D
( while true; do touch "$K" 2>/dev/null; sleep 600; done ) & KEEP=$!
node -e 'const p=require(process.argv[1]); require("fs").writeFileSync(process.argv[2], JSON.stringify(p.filter(r=>["effect-ts/effect","floating-ui/floating-ui"].includes(r.id)),null,1))' $S/pins-39.json $D/pins.json
cd $B
node scripts/sweep/run.mjs --scratch $D --manifest $D/pins.json --parallel 1 --wall-minutes 60 --local-build $B --installed --output $D/results.json > $D/run.log 2>&1
echo "retry exit $?" >> $S/done.txt
kill $KEEP
