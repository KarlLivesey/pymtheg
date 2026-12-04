#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Reproduce the prepared declaration replay on the pinned dev server.
# Usage: bash drizzle-verified-declarations.sh BUILD INSTALLED_CHECKOUT NEW_SCRATCH
set -euo pipefail
unset NODE_OPTIONS
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0

build=$(realpath "${1:?compiled product directory}")
installed=$(realpath "${2:?exact installed checkout}")
scratch=$(realpath -m "${3:?new directory under the dev-server scratch root}")
[[ "$scratch" == "$(realpath "${PYM_SCRATCH:?}")/"* && ! -e "$scratch" ]]
pin=3bcb6a27ec1f4f1602aeeb0af2f5aec61010d72d
published=eab8bedbb65d5429c54e612ddbd88aa23091d398
sha512=362335619a49d94c72784ebb0e90c367e4ecc3860b5f7b6b4a590d4fb4e6f5e2a850d6f52ef680690cd781842c5acf8043d4d49a6c0c9813825eeaaac5458a29
test "$(git -C "$installed" rev-parse HEAD)" = "$pin"
git -C "$installed" diff --quiet HEAD
test ! -e "$installed/drizzle-orm/dist"
test "$(readlink "$installed/node_modules/drizzle-orm")" = ../drizzle-orm/dist

mkdir -p "$scratch"/{registry,config,cache,tmp}
checkout="$scratch/checkout"
git -c core.hooksPath=/dev/null clone --quiet --no-local --no-hardlinks \
  --no-checkout --no-recurse-submodules "$installed" "$checkout"
git -C "$checkout" -c core.hooksPath=/dev/null checkout --quiet --detach "$pin"
git -C "$checkout" -c core.hooksPath=/dev/null -c protocol.allow=never \
  -c protocol.https.allow=always fetch --quiet --depth=1 --no-tags \
  --no-recurse-submodules https://github.com/drizzle-team/drizzle-orm "$published"
git -C "$checkout" diff --name-only "$pin" "$published" >"$scratch/published.diff"
diff -u - "$scratch/published.diff" <<'PATHS'
.github/workflows/drizzle-pulse-publish.yml
.github/workflows/postgres-publish.yml
.github/workflows/unpublish-release-feature-branch.yaml
PATHS

(
  cd "$scratch/registry"
  export npm_config_cache="$scratch/registry/cache"
  export npm_config_registry=https://registry.npmjs.org
  printf '%s\n' '{"name":"verify-drizzle-input","version":"1.0.0","private":true,"dependencies":{"drizzle-orm":"0.45.4"}}' >package.json
  npm install --ignore-scripts --omit=peer --no-audit --no-fund >install.log 2>&1
  npm audit signatures --ignore-scripts --omit=peer --include-attestations --json >signatures.json 2>signatures.log
  jq -e '.invalid == [] and .missing == []' signatures.json >/dev/null
  npm pack drizzle-orm@0.45.4 --ignore-scripts --json >pack.json 2>pack.log
  archive=$(jq -er '.[0].filename' pack.json)
  test "$(sha512sum "$archive" | cut -d ' ' -f 1)" = "$sha512"
  jq -e --arg integrity "$(jq -er '.[0].integrity' pack.json)" \
    '.packages["node_modules/drizzle-orm"].integrity == $integrity' package-lock.json >/dev/null
  jq -er '.verified[] | select(.name == "drizzle-orm" and .version == "0.45.4") |
    .attestationBundles[] | select(.predicateType == "https://slsa.dev/provenance/v1") |
    .bundle.dsseEnvelope.payload' signatures.json | base64 -d >provenance.json
  jq -e --arg gitCommit "$published" --arg sha512 "$sha512" '
    .subject[0].digest.sha512 == $sha512 and
    .predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit == $gitCommit
  ' provenance.json >/dev/null
)

mkdir -p "$checkout/drizzle-orm/.prepared/node_modules"
cp -a "$scratch/registry/node_modules/drizzle-orm" "$checkout/drizzle-orm/.prepared/node_modules/"
ln -s ".prepared/node_modules/drizzle-orm" "$checkout/drizzle-orm/dist"
find "$installed" -type d -name node_modules -prune -print0 |
  while IFS= read -r -d '' directory; do
    printf '%s\0' "${directory#"$installed"/}"
  done >"$scratch/package-roots"
export PYMTHEG_CONFIG_HOME="$scratch/config" PYMTHEG_CACHE_HOME="$scratch/cache"
export TMPDIR="$scratch/tmp"
timeout --signal=INT --kill-after=30s 3600s unshare -Urnm --propagation private bash -eu -c '
  while IFS= read -r -d "" root; do
    mkdir -p "$2/checkout/$root"
    mount --bind "$1/$root" "$2/checkout/$root"
    mount -o remount,bind,ro "$2/checkout/$root"
  done <"$2/package-roots"
  cd "$2/checkout"
  test "$(realpath node_modules/drizzle-orm)" = "$PWD/drizzle-orm/.prepared/node_modules/drizzle-orm"
  node "$3/dist/cli/main.js" init . --name drizzle-team/drizzle-orm --format json >"$2/init.out" 2>"$2/init.err"
  for mode in cold warm; do
    status=0
    node "$3/dist/cli/main.js" graph index --json >"$2/$mode.out" 2>"$2/$mode.err" || status=$?
    printf "%s\n" "$status" >"$2/$mode.exit"
    test "$status" = 0
  done
' _ "$installed" "$scratch" "$build"
git -C "$checkout" diff --quiet HEAD
for mode in cold warm; do
  jq '{status,counts,index:(.sync.report|{analyzed,unchanged})}' "$scratch/$mode.out"
done
