// SPDX-License-Identifier: MIT
// The worker that answers Studio's code graph reads. It keeps one read-only
// connection to the project's graph store and the answers it gave for the
// store's current data version, so a large project's folder aggregates run
// once per index and never block Studio's server thread.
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

function answer(state: WorkerState, request: CodeGraphRequest): unknown {
  const store = current(state);
  if (!store) return { indexExists: false };
  const key = JSON.stringify(request);
  if (state.answers.has(key)) return state.answers.get(key);
  const result =
    request.op === "status"
      ? { indexExists: true, counts: graphStore.counts(store) }
      : request.op === "folder"
        ? folderNodes((state.files ??= projectFiles(store)), request.dir)
        : request.op === "folder-links"
          ? folderLinks(
              (state.files ??= projectFiles(store)),
              (state.pairs ??= filePairs(store, state.files)),
              request.dir,
            )
          : request.op === "file"
            ? fileView(store, request.path)
            : request.op === "source"
              ? symbolSource(store, request.id)
              : request.op === "detail"
                ? nodeDetail(store, request.node)
                : searchNodes(store, request.text);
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
