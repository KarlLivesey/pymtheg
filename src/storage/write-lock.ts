// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { diskFailure } from "./sqlite-errors.js";

/**
 * How a write waits for another connection's write lock. A graph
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
  // Taken already by `takeWriteLock`: the transaction is open.
  if (begun.delete(db)) {
    if (statements) db.exec(statements);
    return;
  }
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

/**
 * Undoes `db`'s transaction after `error` and returns the error to throw.
 * On a full disk or an I/O error SQLite has already rolled back itself; a
 * ROLLBACK would then fail and hide the cause. `outcome` is what a full
 * disk's message says became of the write.
 */
export function rolledBack(
  db: DatabaseSync,
  error: unknown,
  outcome?: string,
): unknown {
  if (db.isTransaction) db.exec("ROLLBACK");
  return diskFailure(error, outcome);
}

/** Connections whose write transaction `takeWriteLock` began for the next write. */
const begun = new WeakSet<DatabaseSync>();

/**
 * Begins `db`'s write transaction for the synchronous write that follows,
 * waiting for another connection's lock between tries without blocking the
 * event loop: no deadline, so a slow writer is waited for and never
 * refused; `signal` ends the wait. The write's own `beginImmediate` then
 * finds the transaction open.
 */
export async function takeWriteLock(
  db: DatabaseSync,
  signal?: AbortSignal,
): Promise<void> {
  if (db.isTransaction) return;
  for (;;) {
    signal?.throwIfAborted();
    const previous = Number(db.prepare("PRAGMA busy_timeout").get()!.timeout);
    db.exec("PRAGMA busy_timeout=0");
    try {
      db.exec("BEGIN IMMEDIATE");
      begun.add(db);
      return;
    } catch (error) {
      // Beginning on a database that is still empty (the design lock's)
      // writes its first page, so this too can find the disk full.
      if (!busy(error)) throw diskFailure(error);
    } finally {
      db.exec(`PRAGMA busy_timeout=${previous}`);
    }
    await pause(LOCK_POLL_MS, undefined, signal ? { signal } : {});
  }
}

/**
 * Runs the synchronous `write` (one transaction begun by `beginImmediate`
 * and committed) once the write lock is taken (`takeWriteLock`). A write
 * that ends without using the transaction (it refused its input first)
 * leaves none open. A write that changed rows without taking the
 * transaction, or took it and left it open, is refused, never kept or
 * silently rolled back: nothing of it is saved, and it fails loudly.
 */
export async function withWriteLock<T>(
  db: DatabaseSync,
  write: () => T,
  signal?: AbortSignal,
): Promise<T> {
  // Inside a caller's transaction the transaction is the caller's.
  const outer = db.isTransaction;
  await takeWriteLock(db, signal);
  const before = changes(db);
  let result: T;
  try {
    result = write();
  } catch (error) {
    releaseWriteLock(db);
    throw error;
  }
  const untaken = begun.has(db);
  releaseWriteLock(db);
  const refused = untaken ? changes(db) !== before : !outer && db.isTransaction;
  if (refused) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw Error(
      "A store write under the write lock did not commit its own transaction (beginImmediate … COMMIT); nothing of it was saved.",
    );
  }
  return result;
}
/** The rows this connection has changed so far. */
const changes = (db: DatabaseSync) =>
  Number(db.prepare("SELECT total_changes() AS n").get()!.n);

/** Ends a transaction `takeWriteLock` began that no write used. */
export function releaseWriteLock(db: DatabaseSync): void {
  if (begun.delete(db) && db.isTransaction) db.exec("ROLLBACK");
}

/** A cell to sleep on where no lock wait is set. */
const sleepCell = new Int32Array(new SharedArrayBuffer(4));

/**
 * Waits until `done()` holds, trying every `LOCK_POLL_MS`. With a lock wait
 * set (a graph worker) there is no deadline and the request's cancel ends
 * it; without one it gives up after `boundMs` and returns false.
 */
export function waitUntil(done: () => boolean, boundMs: number): boolean {
  const wait = lockWait;
  for (let waited = 0; ; waited += LOCK_POLL_MS) {
    if (done()) return true;
    if (wait) {
      wait.check();
      wait.pause(LOCK_POLL_MS);
    } else {
      if (waited >= boundMs) return false;
      Atomics.wait(sleepCell, 0, 0, LOCK_POLL_MS);
    }
  }
}
