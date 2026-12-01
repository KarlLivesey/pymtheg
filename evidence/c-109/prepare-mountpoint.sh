#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Prepare fresh copies of the retained Mountpoint compiler inputs and a
# C-109 declaration for them.
#
# bash prepare-mountpoint.sh <retained-inventory> <fresh-out>
#
# <retained-inventory> holds the hydrated diagnostic checkout's Git objects,
# its Cargo closure, the extracted FUSE files and the signed RPMs (C-68,
# C-103). It is read only. The copies: each Git link exported from the
# parent's objects at the parent's recorded commit (export-gitlink.mjs, from
# C-103), the Cargo home, and the FUSE files with their pkg-config prefix
# moved to the copy, behind a scoped pkg-config wrapper. The declaration
# names the Git links, the FUSE folder and the wrapper. Nothing is fetched.
set -euo pipefail
src=$(realpath "${1:?retained inventory}")
out=${2:?fresh output}
test ! -e "$out"
mkdir -p "$out"
out=$(realpath "$out")
here=$(dirname "$(realpath "$0")")
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_OPTIONAL_LOCKS=0
pin=64a54c55b9db9fcd5b69910920e07e30cacaab87

cp -a "$src/checkout/.git" "$out/source-git"
gitp() { git --git-dir="$out/source-git" "$@"; }
test "$(gitp rev-parse HEAD)" = "$pin"
gitp show "HEAD:.gitmodules" >"$out/gitmodules"

# Each recorded Git link, from the parent's HEAD tree.
gitp ls-tree -r -z HEAD | tr '\0' '\n' | awk '$1 == "160000"' >"$out/gitlinks.tsv"
entries=()
while IFS=$'\t' read -r meta path; do
  commit=$(awk '{print $3}' <<<"$meta")
  name=$(git config -f "$out/gitmodules" --get-regexp '^submodule\..*\.path$' |
    awk -v p="$path" '$2 == p {sub(/^submodule\./, "", $1); sub(/\.path$/, "", $1); print $1}')
  test -n "$name"
  module="$out/source-git/modules/$name"
  stem="$out/gitlinks/${path//\//__}"
  result=$(node "$here/export-gitlink.mjs" "$module" "$commit" "$stem" "$stem.commit")
  entries+=("$(node -e '
    const [path, files, commitObject, result] = process.argv.slice(1);
    const { nested } = JSON.parse(result);
    console.log(JSON.stringify({ path, files, commitObject, ...(nested.length ? { nested } : {}) }));
  ' "$path" "$stem" "$stem.commit" "$result")")
done <"$out/gitlinks.tsv"

# The pinned Cargo closure.
cp -a "$src/cargo" "$out/cargo-home"

# FUSE 2 development files: the signed RPMs, checked, and their x86_64
# payload compared with the retained extraction.
mkdir -p "$out/rpms"
cp -a "$src"/rpms/fuse-devel-2.9.9-25.fc44.x86_64.rpm "$src"/rpms/fuse-libs-2.9.9-25.fc44.x86_64.rpm "$out/rpms/"
(cd "$out" && sha256sum rpms/*.rpm >rpms.sha256)
(cd "$out" && rpm -K rpms/*.rpm >rpms.check)
mkdir -p "$out/rpm-payload"
for rpm in "$out"/rpms/*.rpm; do
  (cd "$out/rpm-payload" && rpm2cpio "$rpm" | cpio -idm --quiet)
done
cp -a "$src/fuse" "$out/fuse"
for pc in $(find "$out/fuse" -name '*.pc'); do
  sed -i "s#^prefix=.*#prefix=$out/fuse/usr#; s#^exec_prefix=.*#exec_prefix=$out/fuse/usr#; s#^libdir=.*#libdir=$out/fuse/usr/lib64#; s#^includedir=.*#includedir=$out/fuse/usr/include#" "$pc"
done
diff -r --exclude='*.pc' "$out/rpm-payload/usr" "$out/fuse/usr" >"$out/fuse-payload.diff" && echo identical >"$out/fuse-payload.check"
mkdir -p "$out/bin"
cat >"$out/bin/pkg-config" <<WRAP
#!/usr/bin/bash
set -euo pipefail
export PKG_CONFIG_PATH="$out/fuse/usr/lib64/pkgconfig\${PKG_CONFIG_PATH:+:\$PKG_CONFIG_PATH}"
exec /usr/bin/pkg-config "\$@"
WRAP
chmod 755 "$out/bin/pkg-config"
PATH="$out/bin:$PATH" pkg-config --modversion fuse >"$out/fuse.version"

# The C-109 declaration: the Git links, the FUSE folder and the wrapper.
node -e '
  const [out, ...entries] = process.argv.slice(1);
  console.log(JSON.stringify({
    version: 1,
    gitlinks: entries.map((e) => JSON.parse(e)),
    native: { paths: [`${out}/fuse`, `${out}/bin`], pkgConfig: `${out}/bin/pkg-config` },
  }, null, 2));
' "$out" "${entries[@]}" >"$out/declaration.json"
printf 'prepared %s (%s Git links)\n' "$out" "${#entries[@]}"
