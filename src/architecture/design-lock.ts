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
 * file: the first write's initialisation makes the folder. Nobody gets it on
 * a design that a later release wrote.
 *
 * The lock is a write transaction on a database file of its own, so a
 * process that stops releases it. It is re-entrant along one call chain (a
 * write that runs another write inside it) and queued within a process. */
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { refuseLaterDesign } from "./design-folder.js";
import { openDatabase, storageDirectory } from "../storage/local.js";
import { releaseWriteLock, takeWriteLock } from "../storage/write-lock.js";

/** Checkouts whose lock the current call chain holds. */
const held = new AsyncLocalStorage<ReadonlySet<string>>();
/** Per checkout, the end of this process's queue for the lock. */
const queues = new Map<string, Promise<void>>();

/** What this process's waits for the lock do when the caller says nothing. */
interface DesignWait {
  signal: AbortSignal;
  /** Told, once, when a wait lasts. */
  waiting: () => void;
}
let designWait: DesignWait | undefined;
/** Sets that, for a process that runs one command. */
export function whileDesignLocked(wait: DesignWait | undefined): void {
  designWait = wait;
}
/** How long a wait goes unsaid. */
const QUIET_MS = 1000;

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
  const { waiting } = designWait ?? {};
  signal ??= designWait?.signal;
  const before = queues.get(root) ?? Promise.resolve();
  let done!: () => void;
  const mine = new Promise<void>((resolve) => (done = resolve));
  const tail = before.then(() => mine);
  queues.set(root, tail);
  // Its turn is passed on once, when it ends (or, stopped while queued,
  // when it reaches the front: it keeps its place in the queue).
  const passOn = () => {
    done();
    if (queues.get(root) === tail) queues.delete(root);
  };
  try {
    count(root, "queued", 1);
    try {
      await (signal ? untilAborted(before, signal) : before);
    } finally {
      count(root, "queued", -1);
    }
  } catch (error) {
    void before.then(passOn);
    throw error;
  }
  try {
    // Beside the planning database; made on first use and kept, a lock
    // file rather than a project store.
    const db = openDatabase(
      join(storageDirectory(root, "planning", true), "design.lock"),
    );
    try {
      count(root, "polling", 1);
      const said =
        waiting &&
        setTimeout(() => {
          designWait!.waiting = () => {};
          waiting();
        }, QUIET_MS);
      try {
        await takeWriteLock(db, signal);
      } finally {
        clearTimeout(said);
        count(root, "polling", -1);
      }
      try {
        refuseLaterDesign(root);
        return await held.run(new Set([...(holding ?? []), root]), use);
      } finally {
        releaseWriteLock(db);
      }
    } finally {
      db.close();
    }
  } finally {
    passOn();
  }
}

/** This process's waiters for a checkout's design lock: queued behind
 * another of its own, or polling the lock (another process may hold it). */
export interface DesignLockWaiters {
  queued: number;
  polling: number;
}
const waiters = new Map<
  string,
  DesignLockWaiters & { watchers: Set<() => void> }
>();
function entryOf(root: string) {
  let entry = waiters.get(root);
  if (!entry)
    waiters.set(root, (entry = { queued: 0, polling: 0, watchers: new Set() }));
  return entry;
}
/** Told of every change to this process's waiters (a process loading on
 * another's behalf reports them to it: studio/design-load-child.ts). */
const waitListeners = new Set<
  (phase: keyof DesignLockWaiters, by: number) => void
>();
export function onDesignLockWait(
  listener: (phase: keyof DesignLockWaiters, by: number) => void,
): () => void {
  waitListeners.add(listener);
  return () => waitListeners.delete(listener);
}
/** The name a checkout's lock and waiters go by (its real path), for
 * counting another process's waits against it later. */
export const designLockKey = (checkout: string) => realpathSync(checkout);
/** Counts waiters of another process as this one's: one waiting on this
 * process's behalf (studio/design-load-process.ts). `key` is the checkout's
 * `designLockKey`, resolved when that wait began. */
export function countDesignLockWait(
  key: string,
  phase: keyof DesignLockWaiters,
  by: number,
) {
  count(key, phase, by);
}
function count(root: string, phase: keyof DesignLockWaiters, by: number) {
  for (const listener of waitListeners) listener(phase, by);
  const entry = entryOf(root);
  entry[phase] += by;
  for (const watcher of [...entry.watchers]) watcher();
  if (!entry.queued && !entry.polling && !entry.watchers.size)
    waiters.delete(root);
}
export function designLockWaiters(checkout: string): DesignLockWaiters {
  const entry = waiters.get(realpathSync(checkout));
  return { queued: entry?.queued ?? 0, polling: entry?.polling ?? 0 };
}
/** Resolves once this process's waiters for `checkout`'s lock satisfy
 * `ready`: a handshake for a wait that cannot be observed from outside. */
export function designLockWaited(
  checkout: string,
  ready: (waiting: DesignLockWaiters) => boolean,
): Promise<void> {
  const root = realpathSync(checkout);
  return new Promise((resolve) => {
    if (ready(designLockWaiters(root))) return resolve();
    const entry = entryOf(root);
    const watcher = () => {
      if (!ready(designLockWaiters(root))) return;
      entry.watchers.delete(watcher);
      resolve();
    };
    entry.watchers.add(watcher);
  });
}

/** `waiting` (which does not fail), or the abort of `signal`, whichever
 * comes first. */
export function untilAborted<T>(
  waiting: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener("abort", stop, { once: true });
    void waiting.then((value) => {
      signal.removeEventListener("abort", stop);
      resolve(value);
    });
  });
}
