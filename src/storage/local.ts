// SPDX-License-Identifier: MIT
/** Local storage boundary. Feature stores own schemas, transactions and queries;
 * only this module chooses project locations and opens SQLite connections. */
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { DatabaseSync, DatabaseSyncOptions } from "node:sqlite";
/** Loaded at first use, after the CLI has filtered node:sqlite's ExperimentalWarning
 * (src/shared/quiet-warnings.ts); a static import would load it before any code runs. */
const sqlite = (): typeof import("node:sqlite") =>
  process.getBuiltinModule("node:sqlite");

import { layout, type StorageItem } from "./layout.js";
import { waitUntil } from "./write-lock.js";
export { layout, type StorageItem } from "./layout.js";
/** Discover a project without interpreting unrelated ancestors' legacy state. */
export function findProjectRoot(start: string): string {
  const initial = resolve(start);
  for (let root = initial; ; root = dirname(root)) {
    for (const marker of [".pymtheg", ".git"])
      try {
        lstatSync(join(root, marker));
        return root;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    if (dirname(root) === root) return initial;
  }
}
/** Has Git ignore all that is in a folder, or only what `names` say, also in a
 * checkout that was never set up (a linked worktree, or a clone that has only
 * the design). An ignore file that is there stays as it is. */
export function keepOutOfGit(directory: string, names = "*\n") {
  try {
    writeFileSync(join(directory, ".gitignore"), names, {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
const kept = ".pymtheg/shared";
/** Pymtheg's own files there, by name: a project can have committed something of
 * its own beside them. The locks are made there too, and `talk/` ignores itself. */
const keptNames = [
  ".gitignore",
  ...Object.values(layout)
    .filter((path) => path.startsWith(`${kept}/`))
    .map((path) => `${basename(path)}*`),
  "*.lock*",
].map((name) => `/${name}\n`);
function keepStoreOutOfGit(directory: string) {
  try {
    keepOutOfGit(directory, keptNames.join(""));
  } catch (error) {
    // Where nothing can be written, no store is made either; one that is there
    // is still read.
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EACCES" && code !== "EPERM" && code !== "EROFS") throw error;
  }
}
/** Read paths never create directories. Every existing component must be real. */
export function storagePath(
  root: string,
  item: StorageItem,
  create = false,
): string {
  let directory = resolve(root);
  const parts = layout[item].split("/");
  for (const part of parts.slice(0, -1)) {
    directory = join(directory, part);
    if (create) {
      try {
        mkdirSync(directory, { mode: 0o700 });
      } catch (error) {
        const { code, syscall } = error as NodeJS.ErrnoException;
        if (code === "EACCES" || code === "EPERM" || code === "EROFS")
          // Said plainly; the code and path stay for callers that name the folder.
          throw Object.assign(
            Error(
              `Cannot create ${directory} (${code}): ${dirname(directory)} is not writable. Make it writable, or work in a writable copy.`,
              { cause: error },
            ),
            { code, syscall, path: directory },
          );
        if (code !== "EEXIST") throw error;
      }
    }
    try {
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.isSymbolicLink())
        throw Error(
          "Project storage must be a real directory, not a symbolic link",
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (create && directory === resolve(root, ".pymtheg/rebuildable"))
      keepOutOfGit(directory);
    if (create && directory === resolve(root, kept))
      keepStoreOutOfGit(directory);
  }
  const file = resolve(root, layout[item]);
  validateDatabaseFiles(file);
  return file;
}
function validateDatabaseFiles(file: string): void {
  for (const path of [file, file + "-wal", file + "-shm", file + "-journal"])
    try {
      const info = lstatSync(path);
      if (!info.isFile() || info.isSymbolicLink())
        throw Error(
          "Project storage must contain regular files, not symbolic links",
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
}
/**
 * SQLite's busy wait on every project database unless a caller sets its own:
 * the longest it accepts, so no deadline. A write takes its write lock first
 * (`write-lock.ts`), waiting for another writer between tries; what is left
 * here is a short lock step, a commit waiting for readers or a read waiting
 * for a commit, which is waited out and never refused on a slow machine.
 */
const busyWaitMs = 2 ** 31 - 1;
/**
 * How long a connection off a graph worker waits for other connections to
 * leave the write-ahead log (`leaveWriteAheadLog`): they may stay open for
 * as long as Studio does. In a graph worker the wait has no deadline and
 * the request's cancel ends it.
 */
export const leaveLogWaitMs = 30_000;
/** A database in a file of its own path, not in memory or named by a URI. */
export const isDatabaseFile = (file: string): boolean =>
  file !== ":memory:" && !file.startsWith("file:");
/** Explicit paths support temporary immutable snapshots and the graph's existing
 * public constructor. Production project callers obtain paths via storagePath. */
export function openDatabase(
  file: string,
  options?: DatabaseSyncOptions,
): DatabaseSync {
  if (isDatabaseFile(file)) validateDatabaseFiles(file);
  const db = new (sqlite().DatabaseSync)(file, {
    timeout: busyWaitMs,
    ...options,
  });
  // macOS: a plain sync does not keep the drive from writing in another order,
  // and a checkpoint relies on the log being there before the database. Set on
  // every connection that can make one.
  if (process.platform === "darwin" && !options?.readOnly)
    db.exec("PRAGMA checkpoint_fullfsync=1");
  return db;
}
/** Copy a consistent SQLite snapshot without loading it into memory. */
export async function copyDatabase(
  db: DatabaseSync,
  file: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  await sqlite().backup(db, file, {
    rate: 256,
    progress: () => signal.throwIfAborted(),
  });
}

/**
 * Local Linux filesystems (statfs magic numbers) on which every process that
 * can open a file shares one kernel's page cache, so SQLite's write-ahead-log
 * index (a memory-mapped `-shm` file) is shared memory: ext2/3/4, XFS, Btrfs,
 * tmpfs, ramfs, ZFS, F2FS, bcachefs, overlayfs (container layers), JFS,
 * ReiserFS. Not listed, so never given a write-ahead log: network and
 * host-shared filesystems (NFS, SMB/CIFS, 9p, virtiofs, FUSE, Ceph, ...),
 * where shared memory does not reach every process using the file.
 */
const sharedMemoryFilesystems = new Set([
  0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x858458f6, 0x2fc12fc1,
  0xf2f52010, 0xca451a4e, 0x794c7630, 0x3153464a, 0x52654973,
]);
/**
 * Whether this SQLite has the fix for the write-ahead-log reset bug (database
 * corruption when two connections write or checkpoint at the same instant;
 * SQLite 3.7.0 through 3.51.2, and the withdrawn 3.52.0). Fixed in 3.51.3 and
 * 3.53.0 and later, with backports 3.50.7 and 3.44.6. An unknown or
 * unparsable version counts as not fixed.
 */
export function sqliteWalResetFixed(version: string | undefined): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:\.\d+)?$/.exec(version ?? "");
  if (!match) return false;
  const [major, minor, patch] = match.slice(1).map(Number) as [
    number,
    number,
    number,
  ];
  if (major !== 3) return major > 3;
  if (minor >= 53) return true;
  const firstFixed: Record<number, number> = { 51: 3, 50: 7, 44: 6 };
  return firstFixed[minor] !== undefined && patch >= firstFixed[minor];
}
/**
 * Why a database file in `directory` may not use a write-ahead log, or
 * undefined when it may: on a local disk (Linux's, listed above; APFS on
 * macOS, but not where it is kept in step with a cloud drive), with a SQLite that has the write-ahead-log reset fix. Elsewhere the
 * rollback journal is kept.
 */
export function writeAheadLogRefused(
  directory: string,
  sqliteVersion: string | undefined = process.versions.sqlite,
): string | undefined {
  if (!sqliteWalResetFixed(sqliteVersion))
    return `SQLite ${sqliteVersion ?? "of an unknown version"} has a fault in its write-ahead log`;
  try {
    if (process.platform === "darwin" && inSyncedFolder(directory))
      return "the project is in a folder that macOS keeps in step with a cloud drive";
    const { type } = statfsSync(directory);
    if (
      process.platform === "linux"
        ? sharedMemoryFilesystems.has(type)
        : // macOS numbers its filesystems as it loads them. The system's own
          // disk is APFS (every macOS this Node.js runs on starts from one).
          process.platform === "darwin" && type === statfsSync("/").type
    )
      return undefined;
  } catch {
    // Not readable: taken as not safe.
  }
  return "the project is not on a disk where a write-ahead log is known to be safe";
}
/** macOS keeps iCloud Drive and other providers' drives in these folders, on
 * the system's own disk. (The desktop and the documents folder, which iCloud
 * can keep too, are not told from others.) */
function inSyncedFolder(directory: string): boolean {
  const path = realpathSync.native(directory) + sep;
  const library = join(realpathSync.native(homedir()), "Library");
  return ["Mobile Documents", "CloudStorage"].some((name) =>
    path.startsWith(join(library, name) + sep),
  );
}
export const writeAheadLogSafe = (
  ...where: Parameters<typeof writeAheadLogRefused>
): boolean => writeAheadLogRefused(...where) === undefined;
/**
 * Journal mode for one writable connection to a rebuildable database whose
 * trust comes from a completion record (the graph), chosen before its first
 * write. A write-ahead log with synchronous=NORMAL commits without a sync;
 * after a crash or power loss the database is the state after some prefix of
 * its commits, never a mixture. The switch into the log never waits: if
 * another connection prevents it, the connection keeps the rollback journal
 * with full syncs. Where a write-ahead log is not safe, this connection never
 * writes in one: a log left by a killed run is checkpointed and removed first,
 * waiting for other connections up to the writer wait, and otherwise the write
 * fails as "database is locked". The SQLite version is the connection's own
 * engine (`sqlite_version()`), unless a test supplies one.
 */
export function openWriteAheadLog(
  db: DatabaseSync,
  file: string,
  sqliteVersion: string | undefined = String(
    db.prepare("SELECT sqlite_version() AS version").get()!.version,
  ),
): boolean {
  const safe =
    isDatabaseFile(file) && writeAheadLogSafe(dirname(file), sqliteVersion);
  if (!safe) {
    leaveWriteAheadLog(db);
    return false;
  }
  const mode = switchJournal(db, "WAL");
  // A checkpoint syncs the log and the database. Every 10,000 pages (40 MB
  // of log) instead of SQLite's 1,000 took a cold restic index from 73 s to
  // 52 s, the same as with no sync at all. C-37: a checkpoint
  // also copies every page changed since the last one into the database,
  // and with batched commits fewer checkpoints copy hot pages fewer times: a
  // cold cli/cli on disk spent 54 s in commits at 10,000 pages, 44 s at
  // 50,000 and 26 s at 100,000 (Vector 87, 83 and 56 s). The log is at most
  // the threshold plus one transaction, which a run keeps to about one
  // batch: at 100,000 pages it peaked at 553 MiB on cli/cli (a 463 MiB
  // store), 499 MiB on Vector (921 MiB) and 376 MiB on restic (130 MiB).
  // After a checkpoint the log is cut back to 64 MiB, so a long-lived
  // connection does not keep the largest log on disk. A completed run's
  // record is committed with a full sync, which on Linux makes the log up to
  // it durable whatever the threshold. On macOS the drive may still hold it
  // unwritten: a power cut can lose a finished index, which is then made again.
  if (mode === "wal")
    db.exec(
      "PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=100000; PRAGMA journal_size_limit=67108864",
    );
  return mode === "wal";
}
/**
 * Leave a write-ahead log (SQLite does not apply its busy wait to this), so
 * that a connection that must not use one never writes in it. Retries while
 * another connection is open (`waitUntil`).
 */
function leaveWriteAheadLog(db: DatabaseSync): void {
  if (switchJournal(db, "DELETE") !== "wal") return;
  if (waitUntil(() => switchJournal(db, "DELETE") !== "wal", leaveLogWaitMs))
    return;
  throw Error(
    "database is locked: another connection holds the graph's write-ahead log, which this SQLite must not write in",
  );
}
/**
 * Back to the rollback journal before closing the last connection, so a store
 * at rest has the same format as one written with a rollback journal: readers
 * in a directory they cannot write, and older builds, open it as before.
 * Another open connection keeps the log until the last writer closes. The
 * switch's own transaction runs with a full sync, as every rollback-journal
 * commit does.
 */
export function closeWriteAheadLog(db: DatabaseSync): void {
  db.exec("PRAGMA synchronous=FULL");
  switchJournal(db, "DELETE");
}
function switchJournal(db: DatabaseSync, mode: "WAL" | "DELETE"): string {
  const wait = db.prepare("PRAGMA busy_timeout").get()!.timeout as number;
  db.exec("PRAGMA busy_timeout=0");
  try {
    return db.prepare(`PRAGMA journal_mode=${mode}`).get()!
      .journal_mode as string;
  } catch {
    // "database is locked": another connection is open; keep the current mode.
    return db.prepare("PRAGMA journal_mode").get()!.journal_mode as string;
  } finally {
    db.exec(`PRAGMA busy_timeout=${Number(wait)}`);
  }
}
export function storageDirectory(
  root: string,
  item: StorageItem,
  create = false,
): string {
  return dirname(storagePath(root, item, create));
}
