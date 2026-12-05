#!/usr/bin/env bash
# One-file re-index timings on the dev server: cold, unchanged, and a
# comment, body and new-export edit of one file (each reverted; the revert
# must equal the cold store). Run from the mirrored tree root:
#   bash evidence/reindex-one-file/measure.sh <label> [corpus...]
# Corpora: Vector (pinned copy; vector2 edits a file whose links meet no
# lookup cut), restic (pinned copy), this repository's
# src/ as it is in the tree being measured (copied once per label).
set -euo pipefail
label=${1:?label}; shift
corpora=${*:-vector restic src}
tree=$(pwd); S=${PYM_SCRATCH:?}
[ -f "$tree/dist/graph/index.js" ] || { npm ci --ignore-scripts --no-audit --no-fund >/dev/null && npm run build:core >/dev/null; }
mkdir -p "$S/pins" "$S/out"
pin() { # corpus -> pin name
  case $1 in vector) echo vectordotdev_vector;; vector2) echo vectordotdev_vector-file-server;; restic) echo restic_restic;; src) echo pymtheg-src;; esac
}
id() {
  case $1 in vector) echo vectordotdev/vector;; vector2) echo vectordotdev/vector-file-server;; restic) echo restic/restic;; src) echo pymtheg-src;; esac
}
for c in $corpora; do
  p="$S/pins/$(pin "$c")"
  [ -d "$p" ] && continue
  if [ "$c" = src ]; then
    mkdir -p "$p" && cp -r "$tree/src" "$tree/package.json" "$tree/tsconfig.json" "$p/"
  else
    cp -r ~/pymtheg-dev/corpora/${c%2} "$p" && chmod -R u+w "$p"
  fi
done
for c in $corpora; do
  node scripts/reindex/measure.mjs "$tree/dist" "$S" "$(id "$c")" "$S/out/$label" > "$S/out/$label-$c.log" 2>&1 &
done
wait
for c in $corpora; do cat "$S/out/$label-$c.log"; done
