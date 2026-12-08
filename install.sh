#!/bin/sh
# SPDX-License-Identifier: MIT
#
# Pymtheg standalone installer: downloads a bundle with its own Node.js
# runtime from GitHub Releases, so neither Node nor npm is needed.
#
#   curl -fsSL https://raw.githubusercontent.com/KarlLivesey/pymtheg/main/install.sh | sh
#
# Upgrade:   pymtheg upgrade (or run the same command again).
# Uninstall: curl -fsSL .../install.sh | sh -s -- --uninstall
#            (refused while Pymtheg sessions run from it; --uninstall --force removes it anyway;
#            also removes the agent entries 'pymtheg install' added globally)
#
# Environment:
#   PYMTHEG_VERSION        release tag to install (default: the latest release)
#   PYMTHEG_INSTALL_DIR    where bundles go (default: ~/.local/share/pymtheg)
#   PYMTHEG_BIN_DIR        where the pymtheg link goes (default: ~/.local/bin)
#   PYMTHEG_DOWNLOAD_BASE  release download base, for mirrors and testing
#                          (default: https://github.com/KarlLivesey/pymtheg/releases/download);
#                          files are read from BASE/TAG/, and "latest" from BASE/latest
set -eu

REPO="KarlLivesey/pymtheg"
INSTALL_DIR="${PYMTHEG_INSTALL_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pymtheg}"
BIN_DIR="${PYMTHEG_BIN_DIR:-$HOME/.local/bin}"
BASE="${PYMTHEG_DOWNLOAD_BASE:-https://github.com/$REPO/releases/download}"
# The install record: which folder this installer owns and the versions it made there.
RECEIPT=".pymtheg-install"
nl='
'

say() { printf '%s\n' "$*"; }
fail() { printf 'pymtheg: %s\n' "$*" >&2; exit 1; }

case "$INSTALL_DIR" in /*) ;; *) fail "PYMTHEG_INSTALL_DIR must be an absolute path." ;; esac
case "$BIN_DIR" in /*) ;; *) fail "PYMTHEG_BIN_DIR must be an absolute path." ;; esac
case "$INSTALL_DIR$BIN_DIR" in *"$nl"*) fail "install paths must not contain a line break." ;; esac

# A release tag is used as a folder name: one plain path part, never . or ..
valid_version() {
  case "$1" in v[0-9]*) ;; *) return 1 ;; esac
  case "$1" in *[!0-9A-Za-z._-]* | *..*) return 1 ;; esac
}
listed() { case "$nl$2$nl" in *"$nl$1$nl"*) return 0 ;; esac; return 1; }

# Sets $root to the install folder with every link resolved.
resolve_root() {
  [ -d "$INSTALL_DIR" ] || fail "$INSTALL_DIR is not a folder."
  root="$(cd "$INSTALL_DIR" && pwd -P)" || fail "cannot open $INSTALL_DIR."
  [ "$root" != / ] || fail "PYMTHEG_INSTALL_DIR must not be /."
}

# The one version in a folder made before install records (0.2.0): it holds only
# versions/ and a current link that resolves to one of its version folders.
legacy_version() {
  [ -z "$(ls -A "$root" | grep -v -x -e versions -e current -e .in-use | grep -v -e '^\.lock')" ] || return 1
  [ -d "$root/versions" ] && [ ! -L "$root/versions" ] && [ -L "$root/current" ] || return 1
  real="$(cd "$root/current" 2>/dev/null && pwd -P)" || return 1
  valid_version "${real##*/}" && [ "$real" = "$root/versions/${real##*/}" ] || return 1
  printf '%s\n' "${real##*/}"
}

# Fails unless this installer owns $root: its record names $root, or it is a
# 0.2.0 install, or (with "new") the folder is empty. Sets $recorded to the
# versions the installer made there, one per line.
claim() {
  if [ -f "$root/$RECEIPT" ] && [ ! -L "$root/$RECEIPT" ]; then
    [ "$(sed -n 1p "$root/$RECEIPT")" = "pymtheg-install 1" ] \
      && [ "$(sed -n 2p "$root/$RECEIPT")" = "root $root" ] \
      || fail "$INSTALL_DIR/$RECEIPT does not record this folder (was it moved or copied?); nothing changed."
    recorded="$(sed -n 's/^version //p' "$root/$RECEIPT")"
    for v in $recorded; do valid_version "$v" || fail "$INSTALL_DIR/$RECEIPT names an unsafe version '$v'; nothing changed."; done
  elif [ -e "$root/$RECEIPT" ] || [ -L "$root/$RECEIPT" ]; then
    fail "$INSTALL_DIR/$RECEIPT is not a plain file; nothing changed."
  elif [ "${1:-}" = new ] && [ -z "$(ls -A "$root" | grep -v -e '^\.lock')" ]; then
    recorded=""
  else
    recorded="$(legacy_version)" \
      || fail "$INSTALL_DIR was not made by this installer; nothing changed. For a new install, set PYMTHEG_INSTALL_DIR to an empty or new folder."
  fi
  if [ -L "$root/versions" ] || { [ -e "$root/versions" ] && [ ! -d "$root/versions" ]; }; then
    fail "$INSTALL_DIR/versions is not a plain folder; nothing changed."
  fi
  if [ -e "$root/current" ] && [ ! -L "$root/current" ]; then
    fail "$INSTALL_DIR/current is not a link; nothing changed."
  fi
}

# Replaces the record with $root and the given versions.
write_receipt() {
  {
    printf 'pymtheg-install 1\nroot %s\n' "$root"
    for v in "$@"; do printf 'version %s\n' "$v"; done
  } > "$root/$RECEIPT.new" && mv -f "$root/$RECEIPT.new" "$root/$RECEIPT" \
    || fail "cannot write $INSTALL_DIR/$RECEIPT."
}

# True when $link is absent or a link this installer made: it points into the
# install folder. A file or another link there is never replaced or removed.
link="$BIN_DIR/pymtheg"
root=""
our_link() {
  [ -e "$link" ] || [ -L "$link" ] || return 0
  [ -L "$link" ] || return 1
  case "$(readlink "$link")" in "$INSTALL_DIR"/* | "${root:-$INSTALL_DIR}"/*) return 0 ;; esac
  return 1
}

# Removes a version folder the installer made; a link put in its place goes, not its target.
remove_version() {
  d="$root/versions/$1"
  if [ -L "$d" ]; then rm -f "$d"; elif [ -d "$d" ]; then rm -rf "$d"; fi
}

# Sets $used to the versions running processes use, one per line, and
# $holders to those processes, "PID (version)" per line: each
# process marks its version in $root/.in-use/<pid> and removes the mark at
# exit (version-in-use.ts, bin/pymtheg). A mark whose process has gone is
# stale and removed. An empty mark is a launch still resolving `current`;
# it counts as "*", and then nothing is pruned. A process started from a
# version folder also names it on its command line (bin/pymtheg runs node by
# the folder's path), which covers releases whose processes write no marks.
in_use() {
  used=""
  holders=""
  running="$(ps -A -ww -o pid= -o args= 2>/dev/null)" || running=""
  for d in "$root/versions"/*; do
    [ -d "$d" ] || continue
    for pid in $(printf '%s\n' "$running" | grep -F -e "$d/" | awk '{ print $1 }'); do
      hold "$pid" "${d##*/}"
    done
  done
  for m in "$root/.in-use"/*; do
    [ -f "$m" ] || continue
    pid=${m##*/}
    case $pid in '' | *[!0-9]*) continue ;; esac
    if ps -p "$pid" >/dev/null 2>&1; then
      # A mark removed since (its process exited) holds nothing.
      if v="$(sed -n 1p "$m" 2>/dev/null)"; then hold "$pid" "${v:-*}"; fi
    else
      rm -f "$m"
    fi
  done
}
# Records process $1 as using version $2 ("*": still choosing one); never this installer.
hold() {
  [ "$1" != "$$" ] || return 0
  used="$used$nl$2"
  case "$nl$holders" in *"$nl$1 "*) ;; *) holders="$holders$nl$1 ($([ "$2" = "*" ] && echo starting || echo "$2"))" ;; esac
}

# Deletes the recorded versions other than $1 that no running process uses;
# sets $kept to $1 and the versions left, and $pruned to the count deleted.
prune() {
  in_use
  pruned=0
  kept="$1"
  for v in $recorded; do
    [ "$v" != "$1" ] || continue
    [ -e "$root/versions/$v" ] || [ -L "$root/versions/$v" ] || continue
    if listed "*" "$used" || listed "$v" "$used" || ! remove_version "$v"; then
      kept="$kept$nl$v"
    else
      pruned=$((pruned + 1))
    fi
  done
}

# One installer at a time per install folder: install or upgrade (with its
# agent refresh), prune and uninstall. The lock is a symbolic link naming the
# holder's process ID, made atomically by ln -s and removed when it exits. A
# lock whose process has gone is moved aside, then removed only if it is
# still that stale lock.
lock="" tmp="" unpack=""
lock_holder() { readlink "$root/.lock" 2>/dev/null; }
try_lock() {
  ln -s "$$" "$root/.lock" 2>/dev/null && lock="$root/.lock" && return 0
  holder="$(lock_holder)" || return 1
  case $holder in '' | *[!0-9]*) return 1 ;; esac
  ! ps -p "$holder" >/dev/null 2>&1 || return 1
  if mv "$root/.lock" "$root/.lock.$$" 2>/dev/null; then
    if [ "$(readlink "$root/.lock.$$")" = "$holder" ]; then rm -f "$root/.lock.$$"
    else mv "$root/.lock.$$" "$root/.lock" 2>/dev/null; fi
  fi
  ln -s "$$" "$root/.lock" 2>/dev/null && lock="$root/.lock"
}
take_lock() {
  waited=""
  until try_lock; do
    [ -n "$waited" ] || say "Another Pymtheg install is running (process $(lock_holder)); waiting for it to finish..."
    waited=1
    sleep 1
  done
}
cleanup() {
  [ -z "$tmp" ] || rm -rf "$tmp"
  [ -z "$unpack" ] || rm -rf "$unpack"
  [ -z "$root" ] || rm -f "$root/.in-use/$$"
  if [ -n "$lock" ] && [ "$(readlink "$lock" 2>/dev/null)" = "$$" ]; then rm -f "$lock"; fi
}
trap cleanup EXIT

# Prune only: run by the launcher when versions other than `current` are
# left. It holds the lock, so it also writes the install record without the
# versions it removed.
if [ "${1:-}" = "--prune" ]; then
  [ $# -eq 1 ] || fail "--prune takes no other arguments."
  resolve_root
  claim
  # An installer is at work: it prunes as it finishes.
  try_lock || exit 0
  real="$(cd "$root/current" 2>/dev/null && pwd -P)" || exit 0
  prune "${real##*/}"
  write_receipt $kept
  exit 0
fi

if [ "${1:-}" = "--uninstall" ]; then
  force=""
  [ "${2:-}" != "--force" ] || force=1
  [ $# -eq 1 ] || { [ $# -eq 2 ] && [ -n "$force" ]; } || fail "--uninstall takes only --force."
  if [ -e "$INSTALL_DIR" ] || [ -L "$INSTALL_DIR" ]; then
    resolve_root
    take_lock
    claim
    # Running sessions would fail at their next file load: refuse, changing
    # nothing, unless --force.
    in_use
    if [ -n "$holders" ] && [ -z "$force" ]; then
      {
        printf 'pymtheg: running Pymtheg processes use %s:\n' "$INSTALL_DIR"
        printf '%s\n' "$holders" | sed '/^$/d; s/^/  process /'
      } >&2
      fail "close these sessions (agents, Studio), then run uninstall again; nothing was removed. --uninstall --force removes it anyway."
    fi
    if [ -n "$holders" ]; then
      say "Removing anyway; these processes will fail at their next file load:"
      printf '%s\n' "$holders" | sed '/^$/d; s/^/  process /'
    fi
    # Agents started from the entries 'pymtheg install' added would fail once
    # the program is gone, so those go first, while it can still remove them.
    # Global entries only: entries added to one project stay in that project.
    if [ -x "$root/current/bin/pymtheg" ]; then
      "$root/current/bin/pymtheg" uninstall --yes --location global ||
        say "Could not remove Pymtheg's agent entries; see above. Continuing."
    fi
  fi
  if ! our_link; then
    say "Left $link: it is not a link into $INSTALL_DIR."
  elif [ -L "$link" ]; then
    rm -f "$link"
  fi
  if [ -n "$root" ]; then
    [ ! -L "$root/current" ] || rm -f "$root/current"
    for v in $recorded; do remove_version "$v"; done
    rm -rf "$root/.in-use"
    rm -f "$root/$RECEIPT.new" "$lock"
    lock=""
    rmdir "$root/versions" 2>/dev/null || true
    # The record goes last, so a folder left behind can still be uninstalled later.
    if [ -z "$(ls -A "$root" | grep -v -x -e "$RECEIPT")" ]; then
      rm -f "$root/$RECEIPT"
      rmdir "$root"
    else
      write_receipt
      say "Left $INSTALL_DIR: it holds files this installer did not make."
    fi
  fi
  say "Pymtheg uninstalled (removed its files in $INSTALL_DIR and $link)."
  say "Kept: your trust answers and caches, each project's .pymtheg/ folder, and entries added to one project with 'pymtheg install --location local'."
  exit 0
fi
[ $# -eq 0 ] || fail "unknown argument '$1' (only --uninstall)."

command -v curl >/dev/null 2>&1 || fail "curl is needed to download Pymtheg."
if command -v sha256sum >/dev/null 2>&1; then sha() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then sha() { shasum -a 256 "$1" | cut -d' ' -f1; }
else fail "sha256sum or shasum is needed to verify the download."; fi

# 1. Platform, named as the release archives are.
os="$(uname -s)"
arch="$(uname -m)"
case "$os" in
  Darwin) os="darwin" ;;
  Linux) os="linux" ;;
  MINGW*|MSYS*|CYGWIN*)
    say "On Windows, open PowerShell and run:" >&2
    say "  irm https://raw.githubusercontent.com/$REPO/main/install.ps1 | iex" >&2
    exit 1 ;;
  *) fail "unsupported operating system '$os'." ;;
esac
case "$arch" in
  arm64|aarch64) arch="arm64" ;;
  x86_64|amd64) arch="x64" ;;
  *) fail "unsupported architecture '$arch'." ;;
esac
target="$os-$arch"

# 2. Version: pinned, else the latest release. The releases/latest web
# redirect has no rate limit; the API (60 requests an hour) is the fallback.
version="${PYMTHEG_VERSION:-}"
if [ -z "$version" ] && [ -n "${PYMTHEG_DOWNLOAD_BASE:-}" ]; then
  version="$(curl -fsSL "$BASE/latest" 2>/dev/null | head -n1 | tr -d '[:space:]')" || version=""
fi
if [ -z "$version" ] && [ -z "${PYMTHEG_DOWNLOAD_BASE:-}" ]; then
  version="$(curl -fsSLI -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" 2>/dev/null \
    | sed -n 's#.*/releases/tag/##p')" || version=""
  if [ -z "$version" ]; then
    version="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null \
      | sed -n 's/.*"tag_name": *"\([^"]*\)".*/\1/p' | head -n1)" || version=""
  fi
fi
[ -n "$version" ] || fail "could not find the latest release; set PYMTHEG_VERSION (for example PYMTHEG_VERSION=v0.2.0)."
case "$version" in v*) ;; *) version="v$version" ;; esac
valid_version "$version" || fail "'$version' is not a release tag."

# 3. Check the link can be placed, then download and verify against the release's SHA256SUMS.
[ ! -d "$INSTALL_DIR" ] || resolve_root
our_link || fail "$link exists and is not a link into $INSTALL_DIR; nothing changed. Remove it, or set PYMTHEG_BIN_DIR to another folder."
asset="pymtheg-$target.tar.gz"
say "Installing Pymtheg $version ($target)..."
tmp="$(mktemp -d)"
curl -fsSL "$BASE/$version/$asset" -o "$tmp/$asset" || fail "download failed: $BASE/$version/$asset"
curl -fsSL "$BASE/$version/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "download failed: $BASE/$version/SHA256SUMS"
want="$(awk -v f="$asset" '$2 == f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$want" ] || fail "SHA256SUMS of $version has no entry for $asset."
got="$(sha "$tmp/$asset")"
[ "$got" = "$want" ] || fail "$asset does not match SHA256SUMS ($got, expected $want); nothing installed."

# 4. Claim the folder, record the new version before it exists, unpack it
# beside the others, then move it into place and relink.
mkdir -p "$INSTALL_DIR" || fail "cannot create $INSTALL_DIR."
resolve_root
take_lock
claim new
dest="$root/versions/$version"
if [ -e "$dest" ] || [ -L "$dest" ]; then
  listed "$version" "$recorded" || fail "$dest was not made by this installer; nothing changed."
fi
listed "$version" "$recorded" || recorded="$recorded$nl$version"
write_receipt $recorded
# This installer uses the version it installs, so a prune started by a
# launch meanwhile keeps it.
mkdir -p "$root/versions" "$root/.in-use"
printf '%s\n' "$version" > "$root/.in-use/$$"
in_use
if [ -d "$dest" ] && [ ! -L "$dest" ] && [ "$(sed -n 1p "$dest/.installed" 2>/dev/null)" = "$want" ]; then
  # This release, already installed in full (by an earlier or a concurrent
  # install): used as it is, never replaced.
  say "Reusing   $dest: this release is already installed."
elif [ -d "$dest" ] && [ ! -L "$dest" ] && { listed "*" "$used" || listed "$version" "$used"; }; then
  # The same version, running: replacing its files would break it.
  say "Kept      $dest: it is the same version and in use."
else
  unpack="$root/versions/.unpack-$$"
  mkdir "$unpack" || fail "cannot create $unpack."
  tar -xzf "$tmp/$asset" -C "$unpack" --strip-components=1 || fail "could not unpack $asset."
  # Marks the copy complete, with the archive it came from.
  printf '%s\n' "$want" > "$unpack/.installed"
  remove_version "$version"
  mv "$unpack" "$dest"
  unpack=""
fi
mkdir -p "$BIN_DIR"
ln -sfn "$dest" "$root/current"
ln -sf "$root/current/bin/pymtheg" "$BIN_DIR/pymtheg"
say "Installed $dest"
say "Linked    $BIN_DIR/pymtheg"

# 5. Remove the older versions this installer made that no running process
# uses; anything else in versions/ stays. One still in use is removed by a
# later launch or install once its processes have ended.
prune "$version"
write_receipt $kept
[ "$pruned" -eq 0 ] || say "Removed   $pruned older version(s)"
in_use
for v in $kept; do
  [ "$v" = "$version" ] || ! listed "$v" "$used" || say "Kept      $v: still in use; it is removed once nothing uses it."
done

# 6. PATH: is BIN_DIR on it, and does another pymtheg (an npm global copy) come first?
# `pymtheg upgrade` runs this script with a system PATH and passes the user's
# PATH as PYMTHEG_USER_PATH; it is only read here, never searched for commands.
on_path=0
first=""
oldifs="$IFS"; IFS=:
for dir in ${PYMTHEG_USER_PATH:-$PATH}; do
  [ -n "$dir" ] || continue
  [ "$dir" = "$BIN_DIR" ] && on_path=1
  if [ -z "$first" ] && [ -x "$dir/pymtheg" ] && [ ! -d "$dir/pymtheg" ]; then first="$dir/pymtheg"; fi
done
IFS="$oldifs"
if [ "$on_path" -eq 0 ]; then
  say ""
  say "$BIN_DIR is not on your PATH. Add it, for example in your shell profile:"
  say "  export PATH=\"$BIN_DIR:\$PATH\""
elif [ -n "$first" ] && [ "$first" != "$BIN_DIR/pymtheg" ]; then
  say ""
  say "Warning: another pymtheg comes earlier on your PATH and runs instead:"
  say "  $first"
  say "  (this install: $BIN_DIR/pymtheg)"
  say "Remove the other copy (for an npm install: npm rm -g pymtheg) or put $BIN_DIR first on PATH."
fi

say ""
say "Done. Next: pymtheg install (adds Pymtheg to your coding agents), then in a project: pymtheg init"

# `pymtheg upgrade` has the agent entries refreshed here, by the new version,
# while this installer still holds the install folder's lock.
if [ "${PYMTHEG_UPGRADE_REFRESH:-}" = 1 ]; then
  status=0
  PATH="${PYMTHEG_USER_PATH:-$PATH}" "$root/current/bin/pymtheg" install --refresh --yes || status=$?
  exit "$status"
fi
