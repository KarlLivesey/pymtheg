// SPDX-License-Identifier: MIT
// One index of a project at a time: whoever indexes (a command, auto-sync's
// daemon, an MCP server) holds a lock beside the graph for as long as that
// takes. The others leave it its store: a query answers from what is there,
// an index waits. Where the file system has no locks they take the store from
// each other, as a release without this lock does (commands-retry.ts).
import { setTimeout as pause } from "node:timers/promises";
import { tryLock, type RunLock } from "../storage/process-lock.js";
import * as graphStore from "./store.js";

const pollMs = 50;

/** Whether the graph at this path answers: it is finished, or its first index
 * has published files. */
function answers(graph: string): boolean {
  try {
    const store = graphStore.openSqliteGraphStore(graph, undefined, {
      readOnly: true,
    });
    try {
      return (
        !graphStore.atSyntaxLevel(store) || graphStore.counts(store).files > 0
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
 * query gets "answers" instead when someone is indexing and the graph answers
 * meanwhile. Held once is not enough for that, or for `waiting` to be told:
 * it may be another command that only looked.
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
    if (held && query && answers(graph)) return "answers";
    if (held === 1) waiting?.();
    await pause(pollMs, undefined, { signal });
  }
}
