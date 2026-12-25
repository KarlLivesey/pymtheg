// SPDX-License-Identifier: MIT
// Pruning of a namespace of kept facts in the user's cache folder (the Go
// dependency reads; the Rust dependency facts have the same layout): one
// folder per build key (`<cache>/<namespace>/<key>/…`), entries written
// aside as `<entry>.<pid>.<thread>.tmp` and renamed into place.
//
// A process stamps its own build's folder (`.used`) when it uses it, at
// most once an hour. Pruning runs at most once per process and once a day
// per namespace (the `.pruned` marker), never per entry, and nothing it
// fails at fails the caller. It removes:
// - another build's folder whose stamp is more than a week old (a folder
//   with a missing or odd stamp is stamped now, never removed);
// - a temporary file more than a day old (a write takes milliseconds, so
//   it was abandoned).
// It never follows a link: it does nothing when the namespace or the cache
// folder is one, and it removes only plain folders and plain files.
// (A local process swapping folders for links during a prune, in the
// user's own cache folder, is outside what it defends against.)
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { userCacheDirectory } from "../project/local-trust.js";
import { insideCheckout } from "../project/repository-programs.js";

/** How long another build's folder may go unused before it is removed. */
export const UNUSED_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** How often pruning runs, and how old an abandoned temporary file is. */
export const PRUNE_AGE_MS = 24 * 60 * 60 * 1000;
/** How often a process stamps its build's folder as used. */
export const STAMP_AGE_MS = 60 * 60 * 1000;

const USED = ".used";
const MARKER = ".pruned";
const pruned = new Set<string>();
const stamped = new Map<string, number>();

/**
 * Test hooks: the clock pruning reads (default: the system clock), and
 * forgetting what this process has stamped and pruned.
 */
export const pruneHooks = {
  now: (): number => Date.now(),
  forget: (): void => {
    pruned.clear();
    stamped.clear();
  },
};

/** The entry's type and age, not following a link (undefined: missing). */
async function entry(
  path: string,
): Promise<{ file: boolean; folder: boolean; age: number } | undefined> {
  try {
    const info = await lstat(path);
    return {
      file: info.isFile(),
      folder: info.isDirectory(),
      age: pruneHooks.now() - info.mtimeMs,
    };
  } catch {
    return undefined;
  }
}

/**
 * Sets a plain file's time to now, making it if missing. Opened without
 * following a link and without waiting (a FIFO there never blocks), and
 * left alone unless it is a regular file.
 */
async function touch(path: string): Promise<void> {
  let file;
  try {
    file = await open(
      path,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
  } catch {
    return;
  }
  try {
    if (!(await file.stat()).isFile()) return;
    const now = new Date(pruneHooks.now());
    await file.utimes(now, now);
  } finally {
    await file.close();
  }
}

/**
 * Stamps `<cache>/<namespace>/<key>` as used (at most once an hour per
 * process), and prunes the namespace when it is due (see above). Every
 * failure is ignored. True when each folder on the way is a plain folder,
 * so the cache may be used there.
 */
export async function useAndPrune(
  cache: string,
  namespace: string,
  key: string,
): Promise<boolean> {
  const root = join(cache, namespace);
  const current = join(root, key);
  let usable = false;
  try {
    // Only plain folders, from the cache folder down, each made (one level)
    // below a checked one when missing. The cache folder itself is made with
    // those above it: a user's first run has none.
    if (!(await entry(cache)))
      await mkdir(cache, { recursive: true, mode: 0o700 });
    if (!(await entry(cache))?.folder) return false;
    for (const folder of [root, current]) {
      const found = await entry(folder);
      if (!found) await mkdir(folder, { mode: 0o700 });
      else if (!found.folder) return false;
    }
    usable = true;
    const last = stamped.get(current);
    if (last === undefined || pruneHooks.now() - last >= STAMP_AGE_MS) {
      stamped.set(current, pruneHooks.now());
      await touch(join(current, USED));
    }
    if (pruned.has(root)) return true;
    pruned.add(root);
    const marker = await entry(join(root, MARKER));
    if (marker && (!marker.file || marker.age <= PRUNE_AGE_MS)) return true;
    await touch(join(root, MARKER));
    for (const name of await readdir(root)) {
      const folder = join(root, name);
      if (name === key) {
        await removeAbandoned(folder);
        continue;
      }
      if (!(await entry(folder))?.folder) continue;
      const used = await entry(join(folder, USED));
      if (!used?.file) {
        // No stamp, or not a plain file: counted as used now.
        if (!used) await touch(join(folder, USED));
        continue;
      }
      // rm does not follow links below the folder.
      if (used.age > UNUSED_AGE_MS)
        await rm(folder, { recursive: true, force: true });
    }
  } catch {
    // Pruning is housekeeping: the cache works without it.
  }
  return usable;
}

/**
 * `<user cache>/<namespace>/<key>`, once used and pruned (`useAndPrune`);
 * undefined, so nothing is kept, read back or removed, when the project
 * root is unknown, when the cache folder resolves inside the checkout, when
 * a folder on the way is not a plain folder, or when a test run has no
 * cache folder of its own.
 */
export async function usedCacheFolder(
  root: string | undefined,
  namespace: string,
  key: string,
): Promise<string | undefined> {
  if (process.env.PYMTHEG_TEST && !process.env.PYMTHEG_CACHE_HOME)
    return undefined;
  if (root === undefined) return undefined;
  const cache = userCacheDirectory();
  if (await insideCheckout(cache, root)) return undefined;
  // A folder on the way that is not a plain folder (a link, say, which
  // could lead into the checkout) is not used.
  if (!(await useAndPrune(cache, namespace, key))) return undefined;
  return join(cache, namespace, key);
}

/** Removes abandoned temporary files below `folder` (see above). */
async function removeAbandoned(folder: string): Promise<void> {
  for (const item of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!item.isFile() || !item.name.endsWith(".tmp")) continue;
    const path = join(item.parentPath, item.name);
    const found = await entry(path);
    if (found?.file && found.age > PRUNE_AGE_MS)
      await rm(path, { force: true });
  }
}
