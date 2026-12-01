#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# C-85: a cold and then a warm index of the exact Microsoft TypeScript pin by
# one local build's CLI, with the default Node heap and no combined wall (the
# coverage sweep's 120-minute wall covers checkout, cold and warm together,
# and the cold index alone takes most of it). Each index has a five-hour
# safety timeout. Writes cold.json, warm.json and their GNU time lines.
#
#   evidence/c-85/full-warm.sh <work directory> <build directory> [--installed]
set -uo pipefail
work=$1
build=$2
pin=21ba970871efd2766ee46813d0bb67253e7878fa
root="$work/checkout"
mkdir -p "$root"
git -C "$root" -c core.hooksPath=/dev/null init --quiet --template=
git -C "$root" -c core.hooksPath=/dev/null fetch --quiet --depth 1 --no-tags https://github.com/microsoft/TypeScript.git "$pin"
git -C "$root" -c core.hooksPath=/dev/null checkout --quiet --detach FETCH_HEAD
[ "$(git -C "$root" rev-parse HEAD)" = "$pin" ] || { echo "checkout does not match the pin" >&2; exit 1; }
if [ "${3:-}" = --installed ]; then
  # The sweep's own preparation (scripts/sweep/install.mjs): the declared
  # manager, frozen lockfile, scripts off, caches in the work directory,
  # and its completeness check.
  node --input-type=module -e '
    import { execFileSync } from "node:child_process";
    import { writeFileSync } from "node:fs";
    const [install, root, work] = process.argv.slice(1);
    const { installation, installerCommand, missingPackages } = await import(install);
    const setup = await installation(root, work);
    if (setup.status) throw Error(`install unavailable: ${setup.reason}`);
    const command = await installerCommand(setup, work);
    execFileSync(command, [...(setup.prefix ?? []), ...setup.args], { cwd: root, env: setup.env, stdio: ["ignore", "ignore", "inherit"] });
    const missing = await missingPackages(root);
    writeFileSync(`${work}/install.json`, JSON.stringify({ manager: setup.manager, version: setup.version, args: setup.args, missing: missing.length }));
    if (missing.length) throw Error(`incomplete install: ${missing.length} missing`);
  ' "$(pwd)/scripts/sweep/install.mjs" "$root" "$work" 2>"$work/install.err" ||
    { echo "install failed" >&2; exit 1; }
fi
cli="$build/dist/cli/main.js"
env -u NODE_OPTIONS node "$cli" init "$root" --name microsoft/TypeScript --format json >"$work/init.json" 2>"$work/init.err"
for label in cold warm; do
  /usr/bin/time -f "%e %U %S %M" -o "$work/$label.time" \
    timeout 5h env -u NODE_OPTIONS node "$cli" graph index --root "$root" --json >"$work/$label.json" 2>"$work/$label.err"
  echo "$label exit $?" >>"$work/exits"
done
touch "$work/done"
