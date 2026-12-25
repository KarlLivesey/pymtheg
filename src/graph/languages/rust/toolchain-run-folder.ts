// SPDX-License-Identifier: MIT
/**
 * C-43: a run's own folder: the project copy, the crate-cache overlay, the
 * lock a live run holds, and removal of folders no live run owns.
 */
import { existsSync } from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Unavailable } from "./toolchain-install.js";
import { pathDependencies } from "./toolchain-prepare.js";

/** Directories never copied or listed: version control, build output, dependencies, Pymtheg's own. */
export const skipped = (path: string, name: string, top: boolean) =>
  name === ".git" ||
  name === ".pymtheg" ||
  name === "node_modules" ||
  (top && name === "target") ||
  existsSync(join(path, "CACHEDIR.TAG"));

/** A copy of a directory tree as hard links; a plain copy across devices. */
async function linkTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) await linkTree(source, target);
    else if (entry.isFile())
      try {
        await link(source, target);
      } catch {
        await cp(source, target);
      }
  }
}

const CARGO_CONFIG = ["config.toml", "config"];
/** The user's Cargo configuration can hold logins: its copy goes with the run. */
export async function removeCargoConfig(overlay: string): Promise<void> {
  for (const name of CARGO_CONFIG)
    await rm(join(overlay, name), { force: true }).catch(() => {});
}

/**
 * The run's own CARGO_HOME. The user's configuration is copied; the
 * registry index is hard-linked file by file (cargo may add cache files
 * there). The downloaded archives and git databases are symbolic links to
 * the user's own folders, not read-only copies: offline, cargo only reads
 * them, but nothing stops a build script that writes there. Crates are
 * extracted into the overlay. An overlay a warm folder kept is made again
 * from the user's folders, except the crates already extracted there.
 */
export async function crateCacheOverlay(
  user: string,
  overlay: string,
): Promise<void> {
  await removeCargoConfig(overlay);
  for (const path of ["registry/index", "registry/cache", "git/db"])
    await rm(join(overlay, path), { recursive: true, force: true });
  await mkdir(join(overlay, "registry"), { recursive: true });
  await mkdir(join(overlay, "git"), { recursive: true });
  for (const name of CARGO_CONFIG)
    if (existsSync(join(user, name)))
      await writeFile(join(overlay, name), await readFile(join(user, name)), {
        mode: 0o600,
      });
  if (existsSync(join(user, "registry", "index")))
    await linkTree(
      join(user, "registry", "index"),
      join(overlay, "registry", "index"),
    );
  if (existsSync(join(user, "registry", "cache")))
    await symlink(
      join(user, "registry", "cache"),
      join(overlay, "registry", "cache"),
    );
  if (existsSync(join(user, "git", "db")))
    await symlink(join(user, "git", "db"), join(overlay, "git", "db"));
}

/** A lock the operating system owns, held while a run's folder is in use. */
type RunLock = { close(): void };
export function lockRun(path: string): RunLock | undefined {
  const lock = tryLock(path);
  return lock === "held" ? undefined : lock;
}

const SQLITE_BUSY = 5;
/** The same, telling a lock another process holds from one that cannot be. */
export function tryLock(path: string): RunLock | "held" | undefined {
  let db: DatabaseSync | undefined;
  const close = () => {
    try {
      if (db?.isTransaction) db.exec("ROLLBACK");
      db?.close();
    } catch {
      /* closed */
    }
  };
  try {
    const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
    db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout=0");
    db.exec("BEGIN IMMEDIATE");
    return { close };
  } catch (error) {
    close();
    return (error as { errcode?: number }).errcode === SQLITE_BUSY
      ? "held"
      : undefined;
  }
}

/**
 * Removes a run folder: write permission is added to its directories first
 * when a plain removal fails (a read-only checkout's copy, read-only crate
 * sources). Never throws: a folder it cannot remove is left for the next
 * run's sweep, and the run's own outcome stands.
 */
export async function removeRun(path: string): Promise<boolean> {
  try {
    await rm(path, { recursive: true, force: true });
    return true;
  } catch {
    /* add write permission and retry */
  }
  const open = async (dir: string): Promise<void> => {
    try {
      await chmod(dir, 0o700);
    } catch {
      /* not ours */
    }
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries)
      if (entry.isDirectory()) await open(join(dir, entry.name));
  };
  await open(path);
  try {
    await rm(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** A warm run folder unused this long is removed by the next sweep. */
const WARM_UNUSED_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Removes run folders left by a run that is no longer live: one killed, or
 * one whose cleanup failed. A live run holds a lock the operating system
 * releases when its process ends (`run-<id>.lock`); a folder whose lock can
 * be taken, or that has none, belongs to no live run.
 */
export async function sweepStaleRuns(workDir: string): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(workDir);
  } catch {
    return 0;
  }
  for (const name of names) {
    // A warm folder (toolchain.ts) stays until it has been unused a month.
    if (/^warm-[0-9a-f]{32}$/.test(name)) {
      const lock = lockRun(join(workDir, `${name}.lock`));
      if (!lock) continue; // in use
      try {
        const used = (await stat(join(workDir, name))).mtimeMs;
        if (
          Date.now() - used > WARM_UNUSED_MS &&
          (await removeRun(join(workDir, name)))
        )
          removed++;
      } catch {
        // Gone already.
      } finally {
        lock.close();
      }
      continue;
    }
    if (!/^run-[0-9a-f-]{36}$/.test(name)) continue;
    const lockPath = join(workDir, `${name}.lock`);
    const lock = existsSync(lockPath) ? lockRun(lockPath) : { close() {} };
    if (!lock) continue; // held: a live run
    try {
      if (await removeRun(join(workDir, name))) removed++;
    } finally {
      lock.close();
    }
    await rm(lockPath, { force: true }).catch(() => {});
  }
  return removed;
}

/**
 * Copies the project for a run (C-43 review): directories and regular files
 * only, owner-writable; a FIFO, socket or device is not copied; a symbolic
 * link is copied only when it resolves inside the project, as a relative
 * link inside the copy; an unreadable file or folder is left out. Returns
 * what was left out. The snapshot's Rust files are written over the copy
 * afterwards, so an unreadable Rust file the index captured is still there.
 */
export async function copyProject(
  root: string,
  to: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const left: string[] = [];
  const inside = (path: string) => path === root || path.startsWith(root + sep);
  const walk = async (dir: string, rel: string, out: string) => {
    signal?.throwIfAborted();
    await mkdir(out, { recursive: true, mode: 0o700 });
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      left.push(`${rel || "."}/ (unreadable)`);
      return;
    }
    for (const entry of entries) {
      const source = join(dir, entry.name);
      const target = join(out, entry.name);
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped(source, entry.name, rel === ""))
          await walk(source, path, target);
      } else if (entry.isFile()) {
        try {
          const mode = (await lstat(source)).mode;
          await copyFile(source, target);
          await chmod(target, 0o600 | (mode & 0o111));
        } catch {
          left.push(`${path} (unreadable)`);
        }
      } else if (entry.isSymbolicLink()) {
        const real = await realpath(source).catch(() => null);
        if (real && inside(real)) {
          const there = join(to, relative(root, real));
          await symlink(relative(dirname(target), there) || ".", target);
        } else left.push(`${path} (a link out of the project)`);
      } else left.push(`${path} (not a file or folder)`);
    }
  };
  await walk(root, "", to);
  return left;
}

/**
 * Seventh review 8, and Sol review item 5: every relative path dependency
 * outside the checkout resolves from the copy as it does from the checkout,
 * transitively (`app -> ../dep -> ../child`): a link at the place each would
 * land points at the original folder. One that would land outside the run's
 * own folder cannot be placed.
 */
export async function linkPathDependencies(
  project: string,
  root: string,
  run: string,
  contexts: readonly { path: string; text?: string | undefined }[],
): Promise<Unavailable | undefined> {
  const queue: {
    placed: string;
    original: string;
    manifests: readonly { path: string; text?: string | undefined }[];
  }[] = [{ placed: project, original: root, manifests: contexts }];
  const linked = new Set<string>();
  while (queue.length) {
    const { placed: from, original: origin, manifests } = queue.shift()!;
    for (const { base, value } of pathDependencies(manifests)) {
      if (isAbsolute(value)) continue;
      const clean = value.replace(/[*?[].*$/, "");
      const original = resolve(origin, base, clean);
      const fromRoot = relative(root, original);
      if (!fromRoot.startsWith("..") && !isAbsolute(fromRoot)) continue;
      const placed = resolve(from, base, clean);
      const inRun = relative(run, placed);
      if (!inRun || inRun.startsWith("..") || isAbsolute(inRun))
        return {
          unavailable: `the path dependency ${value} (in ${base || "."}/Cargo.toml) is outside the checkout further than the run's copy can reach`,
        };
      if (linked.has(placed)) continue;
      linked.add(placed);
      if (!existsSync(placed) && existsSync(original)) {
        await mkdir(dirname(placed), { recursive: true });
        await symlink(original, placed);
      }
      let text: string | undefined;
      try {
        text = await readFile(join(original, "Cargo.toml"), "utf8");
      } catch {
        text = undefined;
      }
      if (text !== undefined)
        queue.push({
          placed,
          original,
          manifests: [{ path: "Cargo.toml", text }],
        });
    }
  }
  return undefined;
}
