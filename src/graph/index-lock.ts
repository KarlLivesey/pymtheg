// SPDX-License-Identifier: MIT
// One index of a project at a time: whoever indexes (a command, auto-sync's
// daemon, an MCP server) holds a lock beside the graph for as long as that
// takes. The others leave it its store and wait for what it makes; a query
// asked during a first index answers from what that has published. Where the
// file system has no locks they take the store from each other, as a release
// without this lock does (commands-retry.ts).
import { setTimeout as pause } from "node:timers/promises";
import { tryLock, type RunLock } from "../storage/process-lock.js";
import * as graphStore from "./store.js";

const pollMs = 50;
/** How often a query finds the lock held before it says that it waits. */
const QUIET_POLLS = 20;

/** Whether the graph at this path is a first index's, with files to answer
 * from. */
function answersEarly(graph: string): boolean {
  try {
    const store = graphStore.openSqliteGraphStore(graph, undefined, {
      readOnly: true,
    });
    try {
      return (
        graphStore.atSyntaxLevel(store) && graphStore.counts(store).files > 0
      );
    } finally {
      graphStore.close(store);
    }
  } catch {
    // Not made yet.
    return false;
  }
}

/**
 * The lock, once nobody else holds it (undefined where there can be none). A
 * query gets "answers" instead while a first index has something to answer
 * from. Held once is not enough for that, or for `waiting` to be told: it may
 * be another command that only looked.
 */
export async function indexTurn(
  graph: string,
  query: boolean,
  signal: AbortSignal,
  waiting?: () => void,
): Promise<RunLock | "answers" | undefined> {
  for (let held = 0; ; held++) {
    const lock = tryLock(`${graph}-indexing`);
    if (lock !== "held") return lock;
    if (held && query && answersEarly(graph)) return "answers";
    if (held === (query ? QUIET_POLLS : 1)) waiting?.();
    await pause(pollMs, undefined, { signal });
  }
}
