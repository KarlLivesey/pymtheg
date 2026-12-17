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
import { FOLDER_PAGE_SIZE, matchesFilePage } from "../shared/graph-pages.js";
import { storagePath } from "../storage/local.js";
import { rollupCurrent } from "../graph/store-rollup.js";
import {
  folderLinks,
  type FolderLinks,
  folderNodes,
  type FolderNodes,
  openRollup,
  refreshRollup,
} from "./code-graph-folders.js";
import { nodeDetail, searchNodes, symbolSource } from "./code-graph-detail.js";
import {
  type FocusLocations,
  focusView,
  pathView,
} from "./code-graph-focus.js";
import type { CodeGraphJob, CodeGraphRequest } from "./code-graph-jobs.js";

type FolderRequest = Extract<CodeGraphRequest, { dir: string }>;
interface FolderPage {
  folder: FolderNodes;
  page: number;
  links?: FolderLinks;
}
type Answer = FolderPage | { result: unknown; file: FileView | null };

interface WorkerState {
  root: string;
  store: SqliteGraphStore | null;
  version: number | null;
  answers: Map<string, Answer>;
  locations: FocusLocations;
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
  locations: new Map(),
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
  request: Exclude<CodeGraphRequest, FolderRequest>,
) {
  switch (request.op) {
    case "status":
      // Planning views only need to know whether the graph opened.
      if (request.existsOnly) return { indexExists: true };
      return { indexExists: true, ...graphStore.countsWithFirstProblem(store) };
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
      return focusView(
        store,
        request.id,
        request.direction,
        request.depth,
        state.locations,
      );
    case "path":
      return pathView(
        store,
        request.from,
        request.to,
        request.depth,
        state.locations,
      );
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
    // Status uses one statement. Folder rollups can use another connection
    // and check the version again after reading.
    if (request.op === "status" || "dir" in request) return current();
    // Keep edges with their endpoints, offsets with their source and search
    // hits with their declarations, even when a re-index commits mid-read.
    return graphStore.readCommandSnapshot(store, current);
  });
}

function remember(state: WorkerState, key: string, answer: Answer) {
  if (state.answers.size >= ANSWERS)
    state.answers.delete(state.answers.keys().next().value!);
  state.answers.set(key, answer);
}

/** Nodes and links can arrive in either order. A visible child identifies
 * its page for every breadcrumb into the same folder and index version. */
function folderAnswer(
  state: WorkerState,
  store: SqliteGraphStore,
  { op, dir, offset, anchor }: FolderRequest,
  version: number,
) {
  const key = JSON.stringify([dir, offset, anchor]);
  const exact = state.answers.get(key);
  let cached = exact && "folder" in exact ? exact : undefined;
  const requested = offset / FOLDER_PAGE_SIZE + 1;
  if (!cached) {
    for (const entry of state.answers.values()) {
      if (!("folder" in entry) || entry.folder.dir !== dir) continue;
      if (
        anchor
          ? entry.folder.nodes.some((node) => node.id === anchor)
          : entry.page === requested
      ) {
        cached = entry;
        break;
      }
    }
  }
  let page = cached;
  if (!page) {
    const { page: pageNumber = requested, ...folder } = folderNodes(
      rollup(state, store, "files"),
      dir,
      offset,
      anchor,
    );
    page = { folder, page: pageNumber };
  }
  let links: FolderLinks | undefined;
  if (op === "folder-links")
    links =
      page.links ??
      folderLinks(
        rollup(state, store, "pairs"),
        page.folder,
        store.readCheckpoint,
      );
  const value =
    links ?? (anchor ? { ...page.folder, page: page.page } : page.folder);
  // Rollups can live on a separate connection. Never keep a page or
  // attach links to it if a graph write overlapped the read.
  if (graphStore.commandDataVersion(store) !== version)
    return { ...value, snapshot: null };
  if (links) page.links = links;
  if (!cached) remember(state, key, page);
  return { ...value, snapshot: `${threadId}:${version}` };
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
    state.locations.clear();
    state.source = {};
    state.fresh.clear();
  }
  if ("dir" in request) return folderAnswer(state, store, request, version);
  const key = JSON.stringify(request);
  const cached = state.answers.get(key);
  if (cached && "result" in cached) return cached.result;
  if (request.op === "file") {
    for (const entry of state.answers.values()) {
      if (!("file" in entry)) continue;
      const { file } = entry;
      if (file && file.path === request.path && matchesFilePage(file, request))
        return file;
    }
  }
  const result = read(state, store, request);
  const file = result && "page" in result ? result : null;
  remember(state, key, { result, file });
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
