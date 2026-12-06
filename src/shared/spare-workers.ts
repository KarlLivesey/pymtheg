// SPDX-License-Identifier: MIT
// Pre-started worker threads for a long-lived process (the MCP server). A
// worker thread spends most of a small request loading its modules; a spare
// has already done that and waits for its job. A request takes the spare and
// owns it exactly as it owns a new thread (it terminates it when done or
// cancelled), and the next spare starts in the background. One-shot runs
// pass no pool and start their thread directly.
import { Worker, type WorkerOptions } from "node:worker_threads";

/** At most one waiting spare per worker script, for one long-lived process. */
export interface SparePool {
  spares: Map<string, Worker>;
  /** Spares are dropped after this long without a request. */
  idleMs: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  closed: boolean;
  /** Requests that started on a spare (an observation, not an input). */
  taken: number;
}
export function createSparePool(idleMs = 10 * 60_000): SparePool {
  return {
    spares: new Map(),
    idleMs,
    idleTimer: null,
    closed: false,
    taken: 0,
  };
}
/**
 * A worker running `job`: the pool's spare for `url` when one is waiting,
 * else a new thread. With an open pool, the next spare starts at once.
 */
export function startWorker(
  pool: SparePool | undefined,
  url: URL,
  options: WorkerOptions,
  job: unknown,
): Worker {
  if (!pool || pool.closed)
    return new Worker(url, { ...options, workerData: { job } });
  const spare = pool.spares.get(url.href);
  pool.spares.delete(url.href);
  let worker: Worker;
  if (spare) {
    spare.ref();
    spare.postMessage({ job });
    pool.taken++;
    worker = spare;
  } else worker = new Worker(url, { ...options, workerData: { job } });
  prepare(pool, url, options);
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = setTimeout(() => dropSpares(pool), pool.idleMs);
  pool.idleTimer.unref();
  return worker;
}
/** Starts the spare for `url`; it never keeps the process alive. */
function prepare(pool: SparePool, url: URL, options: WorkerOptions): void {
  const spare = new Worker(url, { ...options, workerData: { spare: true } });
  spare.unref();
  const forget = () => {
    if (pool.spares.get(url.href) === spare) pool.spares.delete(url.href);
  };
  spare.once("error", forget);
  spare.once("exit", forget);
  pool.spares.set(url.href, spare);
}
function dropSpares(pool: SparePool): void {
  if (pool.idleTimer) clearTimeout(pool.idleTimer);
  pool.idleTimer = null;
  for (const spare of pool.spares.values()) void spare.terminate();
  pool.spares.clear();
}
/** Terminates the waiting spares; later requests start their own threads. */
export function closeSparePool(pool: SparePool): void {
  pool.closed = true;
  dropSpares(pool);
}
