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
#            (also removes the agent entries 'pymtheg install' added globally)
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

say() { printf '%s\n' "$*"; }
fail() { printf 'pymtheg: %s\n' "$*" >&2; exit 1; }

# A folder this installer made: it holds versions/ and nothing it did not put there.
ours() { [ -d "$1/versions" ] && [ -z "$(ls -A "$1" | grep -v -x -e versions -e current)" ]; }

if [ "${1:-}" = "--uninstall" ]; then
  # Agents started from the entries 'pymtheg install' added would fail once
  # the program is gone, so those go first, while it can still remove them.
  # Global entries only: entries added to one project stay in that project.
  if [ -x "$INSTALL_DIR/current/bin/pymtheg" ]; then
    "$INSTALL_DIR/current/bin/pymtheg" uninstall --yes --location global ||
      say "Could not remove Pymtheg's agent entries; see above. Continuing."
  fi
  link="$BIN_DIR/pymtheg"
  if [ -L "$link" ]; then
    case "$(readlink "$link")" in
      "$INSTALL_DIR"/*) rm -f "$link" ;;
      *) say "Left $link: it does not point into $INSTALL_DIR." ;;
    esac
  fi
  if [ -d "$INSTALL_DIR" ]; then
    ours "$INSTALL_DIR" || fail "$INSTALL_DIR does not look like a Pymtheg install; nothing removed."
    rm -rf "$INSTALL_DIR"
  fi
  say "Pymtheg uninstalled (removed $INSTALL_DIR and $link)."
  say "Kept: your trust answers and caches in ~/.config/pymtheg and ~/.cache/pymtheg, each project's .pymtheg/ folder, and entries added to one project with 'pymtheg install --location local'."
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

# 3. Download and verify against the release's SHA256SUMS.
asset="pymtheg-$target.tar.gz"
say "Installing Pymtheg $version ($target)..."
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL "$BASE/$version/$asset" -o "$tmp/$asset" || fail "download failed: $BASE/$version/$asset"
curl -fsSL "$BASE/$version/SHA256SUMS" -o "$tmp/SHA256SUMS" || fail "download failed: $BASE/$version/SHA256SUMS"
want="$(awk -v f="$asset" '$2 == f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$want" ] || fail "SHA256SUMS of $version has no entry for $asset."
got="$(sha "$tmp/$asset")"
[ "$got" = "$want" ] || fail "$asset does not match SHA256SUMS ($got, expected $want); nothing installed."

# 4. Unpack beside the versions, then move into place and relink.
mkdir -p "$INSTALL_DIR/versions"
ours "$INSTALL_DIR" || fail "$INSTALL_DIR holds other files; set PYMTHEG_INSTALL_DIR to an empty or new folder."
dest="$INSTALL_DIR/versions/$version"
unpack="$INSTALL_DIR/versions/.unpack-$$"
rm -rf "$unpack"
mkdir -p "$unpack"
tar -xzf "$tmp/$asset" -C "$unpack" --strip-components=1 || { rm -rf "$unpack"; fail "could not unpack $asset."; }
rm -rf "$dest"
mv "$unpack" "$dest"
mkdir -p "$BIN_DIR"
ln -sfn "$dest" "$INSTALL_DIR/current"
ln -sf "$INSTALL_DIR/current/bin/pymtheg" "$BIN_DIR/pymtheg"
say "Installed $dest"
say "Linked    $BIN_DIR/pymtheg"

# 5. Remove older versions. A running process keeps its files until it exits.
pruned=0
for d in "$INSTALL_DIR/versions"/*; do
  [ -d "$d" ] && [ "$d" != "$dest" ] || continue
  rm -rf "$d" && pruned=$((pruned + 1))
done
[ "$pruned" -eq 0 ] || say "Removed   $pruned older version(s)"

# 6. PATH: is BIN_DIR on it, and does another pymtheg (an npm global copy) come first?
on_path=0
first=""
oldifs="$IFS"; IFS=:
for dir in $PATH; do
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
