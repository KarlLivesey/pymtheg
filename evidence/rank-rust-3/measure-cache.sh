#!/usr/bin/env bash
# Usage (dev server, after measure.sh): bash measure-cache.sh CHECKOUT SCRATCH
# Detached: a writable copy of the crate cache as CARGO_HOME (the shared one has
# root-owned index directories), cargo fetch every pin into it, then the toolchain
# sweep with that CARGO_HOME, exported and ranked.
set -u
cd "$1"
. ~/pymtheg-dev/tools/env.sh
export PYM_SCRATCH=$2 TMPDIR=$2
S=$2; CH=$S/cargo-home
k=$(readlink -f "$1/..")
( while true; do touch "$k" "${k%/runs/*}" 2>/dev/null; sleep 300; done ) > /dev/null 2>&1 &
keep=$!
rm -f $S/done2.txt
mkdir -p $CH
cp -r ~/.cargo/registry $CH/ 2> $S/copy.err; [ -d ~/.cargo/git ] && cp -r ~/.cargo/git $CH/ 2>> $S/copy.err
for f in config.toml config; do [ -f ~/.cargo/$f ] && cp ~/.cargo/$f $CH/; done
echo "copied $(du -sh $CH | cut -f1), errors $(wc -l < $S/copy.err)" >> $S/done2.txt
export CARGO_HOME=$CH
: > $S/fetch2.txt
while read id url commit; do
  d=$S/fetch/${id//\//__}
  [ -d $d ] || { echo "$id no copy" >> $S/fetch2.txt; continue; }
  if [ -f $d/Cargo.toml ]; then
    if git -C $d ls-files --error-unmatch Cargo.lock > /dev/null 2>&1; then flag=--locked; else flag=; fi
    (cd $d && CARGO_ENCODED_RUSTFLAGS= cargo fetch $flag) > $d.fetch2.log 2>&1
    echo "$id root ${flag:-resolve} exit $? perm-warnings $(grep -c 'Permission denied' $d.fetch2.log)" >> $S/fetch2.txt
  else
    ok=0; bad=0
    for m in $(cd $d && find . -name Cargo.toml -not -path "*/target/*" | sort); do
      md=$d/$(dirname $m)
      if git -C $md ls-files --error-unmatch Cargo.lock > /dev/null 2>&1; then flag=--locked; else flag=; fi
      (cd $md && cargo fetch $flag) >> $d.fetch2.log 2>&1 && ok=$((ok+1)) || bad=$((bad+1))
    done
    echo "$id per-manifest ok $ok failed $bad" >> $S/fetch2.txt
  fi
done < $S/pins.txt
echo "fetch done" >> $S/done2.txt
m=toolchain2
node scripts/sweep/run.mjs --manifest $S/rust.json --local-build . --output $S/$m-run.json --parallel 4 --scratch $S/$m --rust-toolchain > $S/$m-run.log 2>&1
echo "$m run $?" >> $S/done2.txt
rm -f $S/$m-dump.jsonl
RANK_DUMP=$S/$m-dump.jsonl node --max-old-space-size=16384 scripts/sweep-rank/coverage-export.mjs --results $S/$m-run.json --output $S/$m-cov.json --scratch $S/$m --metadata-root $S/meta/node_modules/pymtheg > $S/$m-export.log 2>&1
echo "$m export $?" >> $S/done2.txt
node evidence/rank-rust-2/rank.mjs $S/$m-cov.json $S/$m-dump.jsonl $S/$m-rank.json > $S/$m-rank.log 2>&1
echo "$m rank $?" >> $S/done2.txt
echo "all done" >> $S/done2.txt
kill $keep
