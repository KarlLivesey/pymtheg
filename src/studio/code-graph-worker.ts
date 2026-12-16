// SPDX-License-Identifier: MIT
// The worker that answers Studio's code graph reads, so none blocks Studio's
// server thread. It keeps one read-only connection to the project's graph
// store, the folder rollup beside it (rebuilt when the graph changed), and
// the answers it gave for the store's current data version.
import "../shared/quiet-warnings.js";
import { parentPort, threadId, workerData } from "node:worker_threads";
import { openGraph } from "../architecture/code-links-graph.js";
import * as graphStore from "../graph/store.js";
import type { SqliteGraphStore } from "../graph/store.js";
import { fileView, type FileView, type SourceCache } from "./code-graph.js";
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
import type { CodeGraphJob, CodeGraphRequest } from "./code-graph-jobs.js";

interface WorkerState {
  root: string;
  store: SqliteGraphStore | null;
  version: number | null;
  answers: Map<string, { result: unknown; file: FileView | null }>;
  source: SourceCache;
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
  source: {},
  rollup: null,
  fresh: new Set(),
};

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
) {
  switch (request.op) {
    case "status":
      // Planning views only need to know whether the graph opened.
      if (request.existsOnly) return { indexExists: true };
      return { indexExists: true, ...graphStore.countsWithFirstProblem(store) };
    case "folder":
      return folderNodes(
        rollup(state, store, "files"),
        request.dir,
        request.offset,
        request.anchor,
      );
    case "folder-links":
      // Links name the children shown, so both parts are needed.
      rollup(state, store, "files");
      return folderLinks(
        rollup(state, store, "pairs"),
        request.dir,
        request.offset,
        store.readCheckpoint,
        request.anchor,
      );
    case "file":
      return fileView(
        store,
        request.path,
        state.source,
        request.page,
        request.anchor,
      );
    case "source":
      return symbolSource(store, request.id, state.source);
    case "detail":
      return nodeDetail(
        store,
        request.node,
        request.includeSource,
        state.source,
      );
    case "focus":
      return focusView(store, request.id, request.direction, request.depth);
    case "path":
      return pathView(store, request.from, request.to, 6);
    case "search":
      return searchNodes(store, request.text, request.scope, request.path);
  }
}

function answer(
  state: WorkerState,
  request: CodeGraphRequest,
  check: () => void,
): unknown {
  try {
    state.store ??= openGraph(state.root);
  } catch (error) {
    if (!(error instanceof graphStore.GraphIndexUnborn)) throw error;
  }
  const store = state.store;
  if (!store) return { indexExists: false };
  const current = () => answerForVersion(state, store, request);
  return graphStore.withReadCheckpoint(store, check, () => {
    // Pin the version check and the selection together. A concurrent index
    // must not mix offsets and source, or note matches and declarations.
    if (
      request.op === "file" ||
      request.op === "detail" ||
      request.op === "source" ||
      request.op === "search"
    )
      return graphStore.readCommandSnapshot(store, current);
    return current();
  });
}

function answerForVersion(
  state: WorkerState,
  store: SqliteGraphStore,
  request: CodeGraphRequest,
): unknown {
  const version = graphStore.commandDataVersion(store);
  if (version !== state.version) {
    state.version = version;
    state.answers.clear();
    state.source = {};
    state.fresh.clear();
  }
  const key = JSON.stringify(request);
  const cached = state.answers.get(key);
  if (cached) return cached.result;
  if (request.op === "file") {
    // Different jumps can open the same page. Only visible declarations
    // identify it directly. Folded ones still need their owner's page.
    for (const { file } of state.answers.values()) {
      if (!file || file.path !== request.path) continue;
      if (
        request.anchor
          ? file.symbols.some((symbol) => symbol.id === request.anchor)
          : file.page === request.page
      )
        return file;
    }
  }
  const value = read(state, store, request);
  let result: unknown = value;
  if (request.op === "folder" || request.op === "folder-links") {
    // These reads can use a separate rollup connection. Discard a read
    // spanning a write. SQLite data_version is local to one worker's store.
    if (graphStore.commandDataVersion(store) !== version)
      return { ...value, snapshot: null };
    result = { ...value, snapshot: `${threadId}:${version}` };
  }
  if (state.answers.size >= ANSWERS)
    state.answers.delete(state.answers.keys().next().value!);
  const file = value && "page" in value && "symbols" in value ? value : null;
  state.answers.set(key, { result, file });
  return result;
}

parentPort!.on("message", (job: CodeGraphJob) => {
  const { id, cancelled } = job;
  // The server has already settled a disconnected caller. Skip queued
  // reads before opening the store and never send abandoned results.
  const abandoned = () => Atomics.load(cancelled, 0);
  const check = () => {
    if (abandoned()) throw Error("Code graph read cancelled");
  };
  if (abandoned()) return;
  try {
    const result = answer(state, job.request, check);
    if (!abandoned()) parentPort!.postMessage({ id, result });
  } catch (error) {
    if (abandoned()) return;
    parentPort!.postMessage({
      id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
