// SPDX-License-Identifier: MIT
import { openSqliteGraphStore, SqliteGraphStore } from "../graph/store.js";
import { storagePath } from "./local.js";

/** Project graph entry point; the core's explicit-path interface remains intact. */
export function openProjectGraph(
  root: string,
  projectId: string,
): SqliteGraphStore {
  return openSqliteGraphStore(storagePath(root, "graph", true), projectId);
}
