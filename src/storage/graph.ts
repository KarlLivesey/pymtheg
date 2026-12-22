// SPDX-License-Identifier: MIT
import { openSqliteGraphStore, SqliteGraphStore } from "../graph/store.js";
import { rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { storagePath } from "./local.js";

/** Project graph entry point; the core's explicit-path interface remains intact. */
export function openProjectGraph(
  root: string,
  projectId: string,
): SqliteGraphStore {
  return openSqliteGraphStore(storagePath(root, "graph", true), projectId);
}

/**
 * Removes the graph a release before the numbered layout left, with the files
 * beside it. Called when an index has completed: it was not read, and nothing
 * else is kept in it. A program of that release may still have it open. Then
 * Windows refuses, nothing beside it goes, and the next completed index tries
 * again; elsewhere that program goes on with the file it has.
 */
export function removeGraphBefore(root: string): void {
  try {
    const graph = storagePath(root, "graphBefore");
    const folders = join(dirname(graph), "code-graph-rollup.sqlite");
    for (const file of [
      ...["", "-wal", "-shm", "-journal", "-turnstile"].map((x) => graph + x),
      ...["", "-wal", "-shm"].map((x) => folders + x),
    ])
      rmSync(file, { force: true });
  } catch {
    // It only takes disk space.
  }
}
