#!/usr/bin/env bash
# Compile each fixture against the `dep` library under editions 2018 and
# 2021 and print one JSON line per result. Usage: check.sh <scratch-dir>
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$1"
mkdir -p "$out"
for edition in 2018 2021; do
  rustc --edition "$edition" --crate-type lib --crate-name dep \
    "$here/fixtures/dep.rs" -o "$out/libdep-$edition.rlib"
  for fixture in "$here"/fixtures/*.rs; do
    name="$(basename "$fixture" .rs)"
    [ "$name" = dep ] && continue
    if log="$(rustc --edition "$edition" --crate-type lib \
      --extern "dep=$out/libdep-$edition.rlib" --emit=metadata \
      -o "$out/$name-$edition.rmeta" "$fixture" 2>&1)"; then
      result=accepted
    else
      result="$(printf '%s\n' "$log" | grep -o 'error\[E[0-9]*\]' | sort -u |
        tr -d '[]' | sed 's/^error//' | paste -sd, -)"
      result="${result:-rejected}"
    fi
    printf '{"fixture":"%s","edition":"%s","result":"%s"}\n' \
      "$name" "$edition" "$result"
  done
done
