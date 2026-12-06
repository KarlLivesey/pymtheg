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
PYMTHEG_BUNDLE=$(cd "$(dirname "$self")/.." && pwd -P)
export PYMTHEG_BUNDLE
exec "$PYMTHEG_BUNDLE/node/bin/node" "$PYMTHEG_BUNDLE/app/dist/cli/main.js" "$@"
