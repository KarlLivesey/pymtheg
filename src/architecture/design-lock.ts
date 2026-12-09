// SPDX-License-Identifier: MIT
/** The design lock: one design write or load at a time per checkout,
 * across every Pymtheg process (CLI, MCP servers, Studio).
 *
 * A design write commits to the planning database and then writes
 * `.pymtheg/design/` and the digest it wrote; a load compares the folder
 * with that digest and may replace the database's design with the folder's.
 * Each is a sequence of steps, so two of them interleaving would make a
 * folder another process is writing look like an outside change. Holding
 * this lock across the whole sequence keeps them apart. A checkout with
 * no `.pymtheg/` yet has no design data to keep apart, and gets no lock
 * file: the first write's initialisation makes the folder.
 *
 * The lock is a write transaction on a database file of its own, so a
 * process that stops releases it. It is re-entrant along one call chain (a
 * write that runs another write inside it) and queued within a process. */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, storageDirectory } from "../storage/local.js";
import { releaseWriteLock, takeWriteLock } from "../storage/write-lock.js";

/** Checkouts whose lock the current call chain holds. */
const held = new AsyncLocalStorage<ReadonlySet<string>>();
/** Per checkout, the end of this process's queue for the lock. */
const queues = new Map<string, Promise<void>>();

/** Whether this call chain holds `checkout`'s design lock. */
export function holdsDesignLock(checkout: string): boolean {
  const holding = held.getStore();
  return (
    !!holding && existsSync(checkout) && holding.has(realpathSync(checkout))
  );
}

export async function withDesignLock<T>(
  checkout: string,
  use: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  if (!existsSync(join(checkout, ".pymtheg"))) return use();
  // One name per checkout, so a nested call finds the lock it holds.
  const root = realpathSync(checkout);
  const holding = held.getStore();
  if (holding?.has(root)) return use();
  const before = queues.get(root) ?? Promise.resolve();
  let done!: () => void;
  const mine = new Promise<void>((resolve) => (done = resolve));
  const tail = before.then(() => mine);
  queues.set(root, tail);
  try {
    // A wait that is stopped stops here too: those queued after it still
    // wait for the ones before it (`tail`).
    await (signal ? untilAborted(before, signal) : before);
    // Beside the planning database; made on first use and kept, a lock
    // file rather than a project store.
    const db = openDatabase(
      join(storageDirectory(root, "planning", true), "design.lock"),
    );
    try {
      await takeWriteLock(db, signal);
      try {
        return await held.run(new Set([...(holding ?? []), root]), use);
      } finally {
        releaseWriteLock(db);
      }
    } finally {
      db.close();
    }
  } finally {
    done();
    if (queues.get(root) === tail) queues.delete(root);
  }
}

/** `waiting`, or the abort of `signal`, whichever comes first. */
function untilAborted(waiting: Promise<void>, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    void waiting.then(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    });
  });
}
