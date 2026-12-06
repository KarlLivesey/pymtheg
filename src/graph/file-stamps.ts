// SPDX-License-Identifier: MIT
/**
 * Source files' content hashes keyed by their stat stamp, as Git's index
 * keeps them, so a freshness check reads only the files whose stamp moved.
 *
 * Content still decides every change: a stamp only lets a walk reuse the
 * hash it recorded for the same bytes. A stamp is device, inode, mode,
 * size, modification and change time (nanoseconds), taken from the reading
 * handle; an entry is recorded only when the handle's stamp is the same
 * before and after the read, so the hash is of exactly those bytes. Git's
 * racy-timestamp rule guards an edit made in the same instant as the hash:
 * an entry stands only when the file's times are safely older than the
 * moment its hash was taken; otherwise the file is read again. A changed
 * stamp means a re-hash, and the same bytes still count as unchanged.
 *
 * The cache is its own file under `.pymtheg/rebuildable/` and never part of
 * the graph store: writing it changes no graph data, completion or version.
 * Any process that hashed a file may record it. It is a cache only: an
 * unreadable, busy or missing cache means files are read, never trusted.
 */
import type { BigIntStats } from "node:fs";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { openDatabase, storagePath } from "../storage/local.js";

/** What a walk recorded when it last hashed one path. Plain data. */
export interface StampedFile {
  module: string | null;
  context: boolean;
  hash: string;
  reason: string | null;
  stamp: string;
  /** Wall-clock milliseconds when the read that produced `hash` began. */
  hashedAt: number;
}

/** One walk's cache: the stamps it may reuse and the ones it took. */
export interface StampCache {
  db: DatabaseSync | null;
  read: StatementSync | null;
  /** Full-hash mode: reuse nothing, still record what is read. */
  verify: boolean;
  taken: Map<string, StampedFile>;
}

/** A file's times must be this much older than its hash to stand on its
 * stamp. Covers coarse filesystem timestamps (FAT keeps two seconds). */
export const racyMarginMs = 2000;

export const stampOf = (s: BigIntStats): string =>
  [s.dev, s.ino, s.mode, s.size, s.mtimeNs, s.ctimeNs].join(":");

/** Git's racy-timestamp rule: the stamp stands for the recorded hash only
 * when the file last changed safely before that hash was taken. */
export function settled(s: BigIntStats, hashedAt: number): boolean {
  const changed = Number(
    (s.mtimeNs > s.ctimeNs ? s.mtimeNs : s.ctimeNs) / 1_000_000n,
  );
  return changed + racyMarginMs < hashedAt;
}

/** The project's stamp cache; without an index folder (nothing indexed
 * yet) or when it cannot be opened, a cache that knows nothing. */
export function openStampCache(root: string, verify = false): StampCache {
  const cache: StampCache = { db: null, read: null, verify, taken: new Map() };
  const file = storagePath(root, "fileStamps");
  if (!existsSync(dirname(file))) return cache;
  try {
    const db = openDatabase(file);
    db.exec(
      "CREATE TABLE IF NOT EXISTS file_stamps(path TEXT PRIMARY KEY,stamp TEXT NOT NULL,hashed_at INTEGER NOT NULL,hash TEXT NOT NULL,module TEXT,context INTEGER NOT NULL,reason TEXT)",
    );
    cache.db = db;
    cache.read = db.prepare(
      "SELECT stamp,hashed_at,hash,module,context,reason FROM file_stamps WHERE path=?",
    );
  } catch {
    closeStampCache(cache);
  }
  return cache;
}

/** The entry recorded for `path`, unless the cache is in full-hash mode. */
export function knownStamp(
  cache: StampCache,
  path: string,
): StampedFile | undefined {
  if (cache.verify) return undefined;
  // This command's own reads first (an index checks the tree twice).
  const taken = cache.taken.get(path);
  if (taken) return taken;
  if (!cache.read) return undefined;
  try {
    const row = cache.read.get(path);
    if (!row) return undefined;
    return {
      stamp: String(row.stamp),
      hashedAt: Number(row.hashed_at),
      hash: String(row.hash),
      module: row.module === null ? null : String(row.module),
      context: Number(row.context) === 1,
      reason: row.reason === null ? null : String(row.reason),
    };
  } catch {
    return undefined;
  }
}

/** Records the stamps this walk took, in one transaction. A busy or
 * read-only cache keeps its old entries: they are only ever reused when
 * their stamp still matches, so nothing stale is trusted. */
export function saveStamps(cache: StampCache): void {
  const db = cache.db;
  if (!db || !cache.taken.size) return;
  try {
    const write = db.prepare(
      "INSERT INTO file_stamps VALUES(?,?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET stamp=excluded.stamp,hashed_at=excluded.hashed_at,hash=excluded.hash,module=excluded.module,context=excluded.context,reason=excluded.reason",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [path, f] of cache.taken)
        write.run(
          path,
          f.stamp,
          f.hashedAt,
          f.hash,
          f.module,
          f.context ? 1 : 0,
          f.reason,
        );
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    cache.taken.clear();
  } catch {
    // A cache only: the next walk reads these files again.
  }
}

export function closeStampCache(cache: StampCache): void {
  try {
    cache.db?.close();
  } catch {
    // Nothing to keep.
  }
  cache.db = null;
  cache.read = null;
}
