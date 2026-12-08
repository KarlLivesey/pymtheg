// SPDX-License-Identifier: MIT
// Pruning of a namespace of kept facts in the user's cache folder (the Go
// dependency reads; the Rust dependency facts have the same layout): one
// folder per build key (`<namespace>/<key>/…`), entries written aside as
// `<entry>.<pid>.<thread>.tmp` and renamed into place.
//
// It runs at most once per process and once a day per namespace (the
// `.pruned` marker), never per entry, and nothing it fails at fails the
// caller. It removes:
// - another build key's folder whose `.used` stamp is older than a day: every
//   process stamps its own key's folder when it starts using it, so two
//   builds in use side by side (a global install and npx) keep both;
// - an interrupted write: a `.tmp` file older than an hour whose writer is
//   not a live process here.
import { mkdir, readdir, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** How old a marker, a stamp or an unused build folder must be. */
export const PRUNE_AGE_MS = 24 * 60 * 60 * 1000;
/** How old an interrupted write must be before it is removed. */
export const TEMPORARY_AGE_MS = 60 * 60 * 1000;

const USED = ".used";
const MARKER = ".pruned";
const done = new Set<string>();

/**
 * Test hooks: the clock pruning reads (default: the system clock), and
 * forgetting which namespaces this process has pruned.
 */
export const pruneHooks = {
  now: (): number => Date.now(),
  forget: (): void => done.clear(),
};

/** Touches `path` (made if missing), so its modification time is now. */
async function touch(path: string): Promise<void> {
  const now = new Date(pruneHooks.now());
  try {
    await utimes(path, now, now);
  } catch {
    await writeFile(path, "");
    await utimes(path, now, now);
  }
}

/** Age in milliseconds of `path`, or undefined when it is missing. */
async function age(path: string): Promise<number | undefined> {
  try {
    return pruneHooks.now() - (await stat(path)).mtimeMs;
  } catch {
    return undefined;
  }
}

/** Whether a process with this id is alive on this machine. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Stamps `<namespace>/<key>` as used, and prunes the namespace when it is
 * due (see above). Once per process for each namespace; every failure is
 * ignored.
 */
export async function useAndPrune(
  namespace: string,
  key: string,
): Promise<void> {
  if (done.has(namespace)) return;
  done.add(namespace);
  try {
    const current = join(namespace, key);
    await mkdir(current, { recursive: true, mode: 0o700 });
    await touch(join(current, USED));
    const marker = await age(join(namespace, MARKER));
    if (marker !== undefined && marker < PRUNE_AGE_MS) return;
    await touch(join(namespace, MARKER));
    for (const entry of await readdir(namespace, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const folder = join(namespace, entry.name);
      if (entry.name === key) {
        await removeInterrupted(folder);
        continue;
      }
      // A folder with no stamp is judged by its own age.
      const used = (await age(join(folder, USED))) ?? (await age(folder));
      if (used !== undefined && used >= PRUNE_AGE_MS)
        await rm(folder, { recursive: true, force: true });
    }
  } catch {
    // Pruning is housekeeping: the cache works without it.
  }
}

/** Removes interrupted writes below `folder` (see above). */
async function removeInterrupted(folder: string): Promise<void> {
  for (const entry of await readdir(folder, {
    recursive: true,
    withFileTypes: true,
  })) {
    const writer = /\.(\d+)\.\d+\.tmp$/.exec(entry.name);
    if (!entry.isFile() || !writer) continue;
    const path = join(entry.parentPath, entry.name);
    const old = await age(path);
    if (
      old !== undefined &&
      old >= TEMPORARY_AGE_MS &&
      !alive(Number(writer[1]))
    )
      await rm(path, { force: true });
  }
}
