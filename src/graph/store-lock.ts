// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";

/**
 * How a graph write waits for another connection's write lock. A graph
 * worker sets this for each request (`waitForWriteLocks`): the wait has no
 * deadline, so a slow writer is waited for and never refused, and it ends
 * at once when the request is cancelled. Unset, a begin uses SQLite's own
 * busy wait (the connection's timeout).
 */
export interface LockWait {
  /** Throws when the request is cancelled. */
  check(): void;
  /** Sleeps up to `ms`, waking early when the request is cancelled. */
  pause(ms: number): void;
}
let lockWait: LockWait | undefined;

/** Sets this thread's lock wait (a graph worker, per request); returns the previous one. */
export function waitForWriteLocks(
  wait: LockWait | undefined,
): LockWait | undefined {
  const previous = lockWait;
  lockWait = wait;
  return previous;
}

/** How often a waiting writer tries the lock again. */
const LOCK_POLL_MS = 20;

const busy = (error: unknown) =>
  /database is locked|SQLITE_BUSY/i.test(String(error));

/**
 * `BEGIN IMMEDIATE` on `db`. With a lock wait set, it is tried without
 * SQLite's busy wait and tried again after each pause until it succeeds or
 * the request is cancelled. C-37 is unchanged: a writer holding the
 * turnstile while it waits still stops the next batch from beginning.
 */
export function beginImmediate(db: DatabaseSync, statements = ""): void {
  const wait = lockWait;
  if (!wait) {
    db.exec(`BEGIN IMMEDIATE;${statements}`);
    return;
  }
  const previous = Number(db.prepare("PRAGMA busy_timeout").get()!.timeout);
  db.exec("PRAGMA busy_timeout=0");
  try {
    for (;;) {
      wait.check();
      try {
        db.exec("BEGIN IMMEDIATE");
        break;
      } catch (error) {
        if (!busy(error)) throw error;
      }
      wait.pause(LOCK_POLL_MS);
    }
  } finally {
    db.exec(`PRAGMA busy_timeout=${previous}`);
  }
  if (statements) db.exec(statements);
}
