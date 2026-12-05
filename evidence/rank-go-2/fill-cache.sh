#!/usr/bin/env bash
# Usage: fill-cache.sh MANIFEST WORKDIR
# Stands in for a user who ran `go mod download`: shallow-clones each Go pin
# at its commit into WORKDIR (the pinned corpus is untouched) and downloads
# the root module's dependencies into the user's module cache.
set -u
manifest=$1 work=$2
mkdir -p "$work"
node -e 'for (const r of require(process.argv[1])) console.log(r.id, r.commit)' "$manifest" |
while read -r id commit; do
  dir="$work/${id//\//__}"
  if [ ! -d "$dir/.git" ]; then
    git init -q "$dir" && git -C "$dir" fetch -q --depth 1 "https://github.com/$id.git" "$commit" &&
      git -C "$dir" checkout -q FETCH_HEAD || { echo "$id clone-failed"; continue; }
  fi
  if [ ! -f "$dir/go.mod" ]; then echo "$id no-root-go.mod"; continue; fi
  if (cd "$dir" && GOFLAGS=-mod=mod GOTOOLCHAIN=local go mod download > "$dir.download.log" 2>&1); then
    echo "$id downloaded"
  else
    echo "$id download-failed $(tail -1 "$dir.download.log")"
  fi
done
