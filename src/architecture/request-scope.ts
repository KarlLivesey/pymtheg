// SPDX-License-Identifier: MIT
/** One request (a Studio route, an MCP tool call): what it holds until it
 * ends, and the planning snapshot it reads. Its first read of a checkout's
 * planning store is the one every later read of that checkout in the
 * request goes through, Studio's own and the commands' (`withStore`), so a
 * store replaced part way through (a backup restored, another process's
 * save) is never mixed with the one it started on. A write the request
 * makes ends that: its next read takes the store as written. */
import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync } from "node:fs";
import type { ArchitectureStore } from "./store.js";

export interface RequestScope {
  /** Set once the request has ended: it then holds and reads nothing more
   * through the scope. */
  ended: boolean;
  /** What the request holds, each with its release, run when it ends. */
  readonly held: Map<ArchitectureStore, () => void>;
  /** The planning store each checkout (by its real path) is read from. */
  readonly snapshots: Map<string, ArchitectureStore>;
}
const scopes = new AsyncLocalStorage<RequestScope>();

/**
 * Runs `run` as one request. Within a running request, runs it as part of
 * that one; work a request started and left running (an announcement after
 * its answer) runs as a request of its own.
 */
export async function withRequestScope<T>(run: () => Promise<T>): Promise<T> {
  if (requestScope()) return run();
  const scope: RequestScope = {
    ended: false,
    held: new Map(),
    snapshots: new Map(),
  };
  try {
    return await scopes.run(scope, run);
  } finally {
    scope.ended = true;
    scope.snapshots.clear();
    for (const release of scope.held.values()) release();
  }
}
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
/** Makes `store`, which the request holds until it ends, the one it reads
 * `root` from. */
export function keepRequestSnapshot(root: string, store: ArchitectureStore) {
  const scope = requestScope(),
    key = checkoutKey(root);
  if (scope && key !== undefined) scope.snapshots.set(key, store);
}
/** After a write of `root`: the request's next read takes the store as
 * written. */
export function endRequestSnapshot(root: string) {
  const scope = requestScope();
  if (!scope?.snapshots.size) return;
  const key = checkoutKey(root);
  if (key !== undefined) scope.snapshots.delete(key);
}
