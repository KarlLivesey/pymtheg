#!/bin/sh
# SPDX-License-Identifier: MIT
# Standalone launcher: runs the app with the Node.js runtime in this bundle.
# It may be reached through a symlink (~/.local/bin/pymtheg), so it follows
# links to find the bundle; readlink -f is not portable to older macOS.
self=$0
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
done
bin=$(dirname "$self")
# In an install.sh folder, mark this process as using a version before
# `current` is resolved, so an upgrade never prunes the version it starts:
# the mark is empty while resolving, then names the version (exec keeps the
# process ID). The installer checks the process is alive (version-in-use.ts).
marks=
case $(cd "$bin/.." 2>/dev/null && pwd) in
  */current)
    root=$(cd "$bin/../.." && pwd -P)
    if [ -f "$root/.pymtheg-install" ]; then
      mkdir -p "$root/.in-use" 2>/dev/null && : > "$root/.in-use/$$" 2>/dev/null && marks="$root/.in-use"
    fi ;;
esac
PYMTHEG_BUNDLE=$(cd "$bin/.." && pwd -P)
export PYMTHEG_BUNDLE
if [ -n "$marks" ]; then
  printf '%s\n' "${PYMTHEG_BUNDLE##*/}" > "$marks/$$"
  # Versions an upgrade kept because they were in use are removed by a later
  # launch once nothing uses them, in the background (detached, so no child
  # of this process is left behind).
  for v in "$root/versions"/*; do
    if [ -d "$v" ] && [ "$v" != "$PYMTHEG_BUNDLE" ]; then
      (PYMTHEG_INSTALL_DIR=$root /bin/sh "$PYMTHEG_BUNDLE/install.sh" --prune </dev/null >/dev/null 2>&1 &)
      break
    fi
  done
fi
exec "$PYMTHEG_BUNDLE/node/bin/node" "$PYMTHEG_BUNDLE/app/dist/cli/main.js" "$@"
