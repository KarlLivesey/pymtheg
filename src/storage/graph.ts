// SPDX-License-Identifier: MIT
import { inOneWrite } from "../graph/numbered/store.js";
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
 * beside it, once: when an index into `store` has completed. The store then
 * records that it is gone, and one that such a release makes later is its own
 * and stays. A file that a program has open cannot be removed on Windows:
 * nothing beside it goes, and the next completed index tries again.
 */
export function removeGraphBefore(root: string, store: SqliteGraphStore): void {
  const { db } = store;
  if (
    db.prepare("SELECT 1 FROM graph_meta WHERE key='graph-before-gone'").get()
  )
    return;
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
    return;
  }
  inOneWrite(store, () =>
    db
      .prepare(
        "INSERT OR IGNORE INTO graph_meta VALUES ('graph-before-gone','1')",
      )
      .run(),
  );
}
