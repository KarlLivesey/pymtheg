// SPDX-License-Identifier: MIT
// The context files (manifests, lockfiles, configurations) an index read,
// kept as the store in use keeps them, so its reads of them serve both.
import { insertRows } from "./rows.js";
import { statement, write, type NumberedStore } from "./store.js";
import type { ContextFile } from "../types.js";

/** Writes a run's context files in place of an earlier run's. */
export function writeContexts(
  store: NumberedStore,
  files: readonly ContextFile[],
): void {
  write(store, () => {
    statement(store, "DELETE FROM graph_contexts").run();
    const rows = files.map((file) => [file.path, JSON.stringify(file)]);
    insertRows(store, "graph_contexts", 2, rows);
    return rows.length;
  });
}
