// SPDX-License-Identifier: MIT
// It stands alone for the worker that reads the code (code-graph-worker.ts):
// with the code links came the design lock, the design folder and zod.
import { existsSync } from "node:fs";
import { openSqliteGraphStore, type SqliteGraphStore } from "../graph/store.js";
import { storagePath } from "../storage/local.js";

/** The code index as it is stored, to be read; none before the first. */
export function openGraph(root: string): SqliteGraphStore | null {
  const path = storagePath(root, "graph");
  // No index yet: a read-only open cannot create one, and SQLite reports a
  // missing file as "unable to open database file", not ENOENT.
  if (!existsSync(path)) return null;
  try {
    return openSqliteGraphStore(path, undefined, { readOnly: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}
