// SPDX-License-Identifier: MIT
// Locks that say whether a process is at some work still.
import type { DatabaseSync } from "node:sqlite";

/** A lock on a file, which the operating system lets go of when its process
 * ends, however it ends. */
export type RunLock = { close(): void };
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
