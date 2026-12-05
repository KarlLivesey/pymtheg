// SPDX-License-Identifier: MIT
// The state of a repository checkout before and after a run.

import { createHash } from "node:crypto";
import { lstat, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { compare } from "./run-env.mjs";

/**
 * Every path in the checkout outside `.git` and the skipped directories,
 * with its type and mode, and the SHA-256 of a regular file's bytes or a
 * symbolic link's target. Two states differ when a preparation step added,
 * removed or changed anything, whatever the sizes and times.
 */
export async function checkoutState(checkout, skip = new Set()) {
  const state = new Map();
  const walk = async (base) => {
    for (const entry of (await readdir(join(checkout, base), { withFileTypes: true })).sort((a, b) => compare(a.name, b.name))) {
      const path = base ? `${base}/${entry.name}` : entry.name;
      if (path === ".git" || skip.has(path)) continue;
      const full = join(checkout, path);
      const stat = await lstat(full);
      if (stat.isDirectory()) {
        state.set(path, `d:${stat.mode}`);
        await walk(path);
      } else if (stat.isSymbolicLink()) {
        state.set(path, `l:${await readlink(full)}`);
      } else if (stat.isFile()) {
        state.set(path, `f:${stat.mode}:${createHash("sha256").update(await readFile(full)).digest("hex")}`);
      } else state.set(path, `o:${stat.mode}`);
    }
  };
  await walk("");
  return state;
}

/**
 * What a configured root could load that this run did not install. Only a
 * real, confined root is searched: a root that is (or passes through) a
 * symbolic link is never followed, so a refused root cannot lead outside the
 * checkout. Inside the root, a symbolic link whose target stays in the
 * checkout is followed as an alias (each real directory once, so cycles
 * end), and a link that leaves the checkout is reported as external.
 * Returns the `node_modules` directories found, under the paths through
 * which they are reached, and the external links.
 */
export async function nestedDependencyDirectories(checkout, path) {
  const found = [];
  const external = [];
  const top = await realpath(checkout);
  let directory = checkout;
  for (const part of path.split("/")) {
    directory = join(directory, part);
    const stat = await lstat(directory).catch(() => undefined);
    if (!stat?.isDirectory()) return { found, external };
  }
  const inside = (real) => real === top || real.startsWith(`${top}/`);
  if (!inside(await realpath(directory))) return { found, external };
  const seen = new Set();
  const walk = async (shown, actual) => {
    const real = await realpath(actual);
    if (seen.has(real)) return;
    seen.add(real);
    const entries = await readdir(actual, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
      const childShown = `${shown}/${entry.name}`;
      let childActual = join(actual, entry.name);
      if (entry.isSymbolicLink()) {
        let target;
        try {
          target = await realpath(childActual);
        } catch {
          continue; // A dangling link loads nothing.
        }
        if (!inside(target)) {
          external.push(childShown);
          continue;
        }
        if (!(await lstat(target)).isDirectory()) continue;
        childActual = target;
      } else if (!entry.isDirectory()) continue;
      if (entry.name === "node_modules") found.push(childShown);
      else await walk(childShown, childActual);
    }
  };
  await walk(path, directory);
  return { found, external };
}

export function changedPaths(before, after) {
  const changed = [];
  for (const [path, value] of before) if (after.get(path) !== value) changed.push(path);
  for (const path of after.keys()) if (!before.has(path)) changed.push(path);
  return changed.sort(compare);
}
