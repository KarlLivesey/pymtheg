// SPDX-License-Identifier: MIT
// The worker that answers Studio's code graph reads. It keeps one read-only
// connection to the project's graph store and the answers it gave for the
// store's current data version, so a large project's folder aggregates run
// once per index and never block Studio's server thread.
import "../shared/quiet-warnings.js";
import { parentPort, workerData } from "node:worker_threads";
import { openGraph } from "../architecture/code-links-graph.js";
import * as graphStore from "../graph/store.js";
import type { SqliteGraphStore } from "../graph/store.js";
import { fileView } from "./code-graph.js";
import {
  filePairs,
  folderLinks,
  folderNodes,
  projectFiles,
  type FilePairs,
  type ProjectFiles,
} from "./code-graph-folders.js";
import { nodeDetail, searchNodes, symbolSource } from "./code-graph-detail.js";
import { focusView, pathView } from "./code-graph-focus.js";
import type { CodeGraphRequest } from "./code-graph-jobs.js";

interface WorkerState {
  root: string;
  store: SqliteGraphStore | null;
  version: number | null;
  answers: Map<string, unknown>;
  /** Aggregates for the store's current data version, read on first use. */
  files: ProjectFiles | null;
  pairs: FilePairs | null;
}
const ANSWERS = 64;
const state: WorkerState = {
  root: (workerData as { root: string }).root,
  store: null,
  version: null,
  answers: new Map(),
  files: null,
  pairs: null,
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
    state.files = state.pairs = null;
  }
  return state.store;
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
      return folderNodes((state.files ??= projectFiles(store)), request.dir);
    case "folder-links":
      state.files ??= projectFiles(store);
      state.pairs ??= filePairs(store, state.files);
      return folderLinks(state.files, state.pairs, request.dir);
    case "file":
      return fileView(store, request.path);
    case "source":
      return symbolSource(store, request.id);
    case "detail":
      return nodeDetail(store, request.node);
    case "focus":
      return focusView(store, request.id, request.direction, request.depth);
    case "path":
      return pathView(store, request.from, request.to, 6);
    case "search":
      return searchNodes(store, request.text);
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
