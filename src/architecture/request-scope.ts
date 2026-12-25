// SPDX-License-Identifier: MIT
/** One request (a Studio route, an MCP tool call): what it holds until it
 * ends, and the planning snapshot it reads. Its first read of a checkout's
 * planning store is the one every later read of that checkout in the
 * request goes through, Studio's own and the commands' (`withStore`), so a
 * file replaced part way through (a backup restored over it) is never
 * mixed with the one it started on. It is one connection, not one
 * transaction: a file read in place (not a write-ahead-log copy) shows a
 * commit another process makes between two of the request's reads. A write
 * the request makes ends it: its next read takes the store as written. */
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import type { ArchitectureStore } from "./store.js";

export interface RequestScope {
  /** Set once the request has ended: it then holds and reads nothing more
   * through the scope. */
  ended: boolean;
  /** What the request holds, each with its release, run and awaited when
   * it ends. */
  readonly held: Map<ArchitectureStore, () => void | Promise<void>>;
  /** The planning store each checkout (by its real path) is read from. */
  readonly snapshots: Map<string, ArchitectureStore>;
  /** Ends its reads' waits for the design lock (`loadDesignTextForRead`). */
  readonly signal: AbortSignal | undefined;
}
const scopes = new AsyncLocalStorage<RequestScope>();

/**
 * Runs `run` as one request. Within a running request, runs it as part of
 * that one; work a request started and left running (an announcement after
 * its answer) runs as a request of its own.
 */
export async function withRequestScope<T>(
  run: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  if (requestScope()) return run();
  const scope: RequestScope = {
    ended: false,
    held: new Map(),
    snapshots: new Map(),
    signal,
  };
  try {
    return await scopes.run(scope, run);
  } finally {
    scope.ended = true;
    scope.snapshots.clear();
    // A release that fails (a store already gone) does not fail the request.
    await Promise.allSettled(
      [...scope.held.values()].map(async (release) => release()),
    );
  }
}
/** Runs `run` as a request of its own, though another may be running: it
 * reads the stores it is given, not that one's. */
export const withOwnScope = <T>(
  run: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> => scopes.exit(() => withRequestScope(run, signal));
/** The running request, or none (outside one, or after it ended). */
export function requestScope(): RequestScope | undefined {
  const scope = scopes.getStore();
  return scope && !scope.ended ? scope : undefined;
}
function checkoutKey(root: string) {
  try {
    return realpathSync(root);
  } catch {
    return undefined;
  }
}
/** The planning store the running request reads `root` from, if it has
 * read it yet. */
export function requestSnapshot(root: string): ArchitectureStore | undefined {
  const scope = requestScope();
  if (!scope?.snapshots.size) return undefined;
  const key = checkoutKey(root);
  const store = key === undefined ? undefined : scope.snapshots.get(key);
  return store && !store.closed ? store : undefined;
}
/** Makes `store` the one the running request reads `root` from, whoever
 * opened it. With `release`, the request also holds it, and releases it
 * when it ends; without, the caller holds it for the request already.
 * False outside a request (nothing is kept). */
export function keepRequestSnapshot(
  root: string,
  store: ArchitectureStore,
  release?: () => void | Promise<void>,
): boolean {
  const scope = requestScope(),
    key = checkoutKey(root);
  if (!scope || key === undefined) return false;
  scope.snapshots.set(key, store);
  if (release && !scope.held.has(store)) scope.held.set(store, release);
  return true;
}
/** After a write of `root`: the request's next read takes the store as
 * written. */
export function endRequestSnapshot(root: string) {
  const scope = requestScope();
  if (!scope?.snapshots.size) return;
  const key = checkoutKey(root);
  if (key !== undefined) scope.snapshots.delete(key);
}
