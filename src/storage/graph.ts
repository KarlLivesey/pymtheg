// SPDX-License-Identifier: MIT
import { inOneWrite } from "../graph/numbered/store.js";
import { openSqliteGraphStore, SqliteGraphStore } from "../graph/store.js";
import { existsSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { storagePath } from "./local.js";

/** Project graph entry point; the core's explicit-path interface remains intact. */
export function openProjectGraph(
  root: string,
  projectId: string,
): SqliteGraphStore {
  return openSqliteGraphStore(storagePath(root, "graph", true), projectId);
}

/** The new graph's record that the one before is gone, or was never there. */
const GONE =
  "INSERT OR IGNORE INTO graph_meta VALUES ('graph-before-gone','1')";
/** Records it if there is none, in the transaction that completes an index. */
export function noteGraphBefore(root: string, { db }: SqliteGraphStore): void {
  let there = true;
  try {
    there = existsSync(storagePath(root, "graphBefore"));
  } catch {
    // Not a plain file: `removeGraphBefore` leaves it too.
  }
  if (!there) db.exec(GONE);
}
/**
 * Removes the graph a release before the numbered layout left, with the files
 * beside it, once: after an index into `store` has completed. One that such a
 * release makes later is its own and stays. A file that a program has open
 * cannot be removed on Windows: nothing beside it goes, and the next completed
 * index tries again. The index is complete whatever happens here.
 */
export function removeGraphBefore(root: string, store: SqliteGraphStore): void {
  try {
    if (
      store.db
        .prepare("SELECT 1 FROM graph_meta WHERE key='graph-before-gone'")
        .get()
    )
      return;
    const graph = storagePath(root, "graphBefore");
    const folders = join(dirname(graph), "code-graph-rollup.sqlite");
    for (const file of [
      ...["", "-wal", "-shm", "-journal", "-turnstile"].map((x) => graph + x),
      ...["", "-wal", "-shm"].map((x) => folders + x),
    ])
      rmSync(file, { force: true });
    inOneWrite(store, () => store.db.exec(GONE));
  } catch {
    // It only takes disk space.
  }
}
