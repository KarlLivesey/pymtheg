// SPDX-License-Identifier: MIT
// The worker that answers Studio's code graph reads, so none blocks Studio's
// server thread. It keeps one read-only connection to the project's graph
// store, the folder rollup beside it (rebuilt when the graph changed), and
// the answers it gave for the store's current data version.
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { openGraph } from "../architecture/code-links-graph.js";
import * as graphStore from "../graph/store.js";
import type { SqliteGraphStore } from "../graph/store.js";
import { fileView } from "./code-graph.js";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { storagePath } from "../storage/local.js";
import { rollupCurrent } from "../graph/store-rollup.js";
import {
  folderLinks,
  folderNodes,
  openRollup,
  refreshRollup,
} from "./code-graph-folders.js";
import { nodeDetail, searchNodes, symbolSource } from "./code-graph-detail.js";
import { focusView, pathView } from "./code-graph-focus.js";
import type { CodeGraphRequest } from "./code-graph-jobs.js";

interface WorkerState {
  root: string;
  store: SqliteGraphStore | null;
  version: number | null;
  answers: Map<string, unknown>;
  /** The folder rollup, opened on first use, and its parts checked for this data version. */
  rollup: DatabaseSync | null;
  fresh: Set<"files" | "pairs">;
}
const ANSWERS = 64;
const state: WorkerState = {
  root: (workerData as { root: string }).root,
  store: null,
  version: null,
  answers: new Map(),
  rollup: null,
  fresh: new Set(),
};

function current(state: WorkerState): SqliteGraphStore | null {
  state.store ??= openGraph(state.root);
  if (!state.store) return null;
  // data_version changes when another connection (an index) commits.
  const version = Number(
    state.store.db.prepare("PRAGMA data_version").get()!.data_version,
  );
  if (version !== state.version) {
    state.version = version;
    state.answers.clear();
    state.fresh.clear();
  }
  return state.store;
}

/**
 * The folder rollup: the graph's own when an index has kept it current, or
 * else one built beside the graph (a store indexed before the rollup).
 */
function rollup(
  state: WorkerState,
  store: SqliteGraphStore,
  part: "files" | "pairs",
): DatabaseSync {
  if (rollupCurrent(store.db)) return store.db;
  const graph = storagePath(state.root, "graph");
  state.rollup ??= openRollup(
    graph,
    join(dirname(graph), "code-graph-rollup.sqlite"),
  );
  if (!state.fresh.has(part)) {
    refreshRollup(state.rollup, part, store.readCheckpoint);
    state.fresh.add(part);
  }
  return state.rollup;
}

function read(
  state: WorkerState,
  store: SqliteGraphStore,
  request: CodeGraphRequest,
): unknown {
  switch (request.op) {
    case "status":
      return { indexExists: true, counts: graphStore.counts(store) };
    case "folder":
      return folderNodes(rollup(state, store, "files"), request.dir);
    case "folder-links":
      // Links name the children shown, so both parts are needed.
      rollup(state, store, "files");
      return folderLinks(rollup(state, store, "pairs"), request.dir);
    case "file":
      return fileView(store, request.path);
    case "source":
      return symbolSource(store, request.id);
    case "detail":
      return nodeDetail(store, request.node, request.includeSource);
    case "focus":
      return focusView(store, request.id, request.direction, request.depth);
    case "path":
      return pathView(store, request.from, request.to, 6);
    case "search":
      return searchNodes(store, request.text, request.scope);
  }
}

function answer(state: WorkerState, request: CodeGraphRequest): unknown {
  const store = current(state);
  if (!store) return { indexExists: false };
  const key = JSON.stringify(request);
  if (state.answers.has(key)) return state.answers.get(key);
  const result = read(state, store, request);
  if (state.answers.size >= ANSWERS)
    state.answers.delete(state.answers.keys().next().value!);
  state.answers.set(key, result);
  return result;
}

parentPort!.on(
  "message",
  ({ id, request }: { id: number; request: CodeGraphRequest }) => {
    try {
      parentPort!.postMessage({ id, result: answer(state, request) });
    } catch (error) {
      parentPort!.postMessage({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
);
