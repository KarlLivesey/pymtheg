// SPDX-License-Identifier: MIT
// The worker that answers Studio's code graph reads, so none blocks Studio's
// server thread. It keeps one read-only connection to the project's graph
// store and the answers it gave for the store's current data version.
import "../shared/quiet-warnings.js";
import { RequestError } from "../shared/request-error.js";
import { parentPort, threadId, workerData } from "node:worker_threads";
import { openGraph } from "../architecture/code-links-graph.js";
import { fileIdentity } from "../architecture/store.js";
import { storagePath } from "../storage/local.js";
import * as graphStore from "../graph/store.js";
import type { SqliteGraphStore } from "../graph/store.js";
import { mayUse } from "../graph/may-use.js";
import { usesOf } from "../graph/uses.js";
import {
  drawnIn,
  fileView,
  linesAround,
  type FileView,
  type SourceCache,
} from "./code-graph.js";
import { FOLDER_PAGE_SIZE, matchesFilePage } from "../shared/graph-pages.js";
import {
  firstWithChoice,
  folderLinks,
  type FolderLinks,
  folderNodes,
  type FolderNodes,
} from "./code-graph-folders.js";
import { codeOfFolder, notReadUnder } from "./code-graph-folder-page.js";
import { namesOfFile, textOfFile } from "./code-file-page.js";
import { fileTies, folderTies } from "./code-graph-ties.js";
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
  /** Which file that is: an index can be removed and made anew. */
  opened: string | null;
  /** How many files that were: another counts its versions from the start. */
  files: number;
  version: number | null;
  answers: Map<string, Answer>;
  locations: FocusLocations;
  source: SourceCache;
}
const ANSWERS = 64;
const state: WorkerState = {
  root: (workerData as { root: string }).root,
  store: null,
  opened: null,
  files: 0,
  version: null,
  answers: new Map(),
  locations: new Map(),
  source: {},
};

function read(
  state: WorkerState,
  store: SqliteGraphStore,
  request: Exclude<CodeGraphRequest, FolderRequest>,
) {
  switch (request.op) {
    case "status":
      // Planning views only need to know whether the graph opened.
      if (request.existsOnly) return { indexExists: true };
      return {
        indexExists: true,
        syntaxOnly: graphStore.atSyntaxLevel(store),
        ...graphStore.countsWithFirstProblem(store),
      };
    case "file":
      return fileView(
        store,
        request.path,
        state.source,
        request.page,
        request.anchor,
      );
    case "file-text":
      return textOfFile(store, request.path, state.source);
    case "file-names":
      return namesOfFile(store, request.path, state.source);
    case "file-ties":
      return fileTies(store, request.path, state.source);
    case "not-read":
      return notReadUnder(store, request.under);
    case "folder-page":
      return codeOfFolder(store, request);
    case "folder-ties":
      return folderTies(store, request.path);
    case "source":
      return symbolSource(store, request.id, state.source);
    case "uses":
      return usesOf(store, request.id, request);
    case "lines":
      return linesAround(store, request.path, request.line, state.source);
    case "may-use":
      return mayUse(store, request.id, request);
    case "detail":
      return nodeDetail(
        store,
        request.node,
        request.includeSource,
        state.source,
      );
    case "drawn-in":
      return drawnIn(store, request.id);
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
  const there = fileIdentity(storagePath(state.root, "graph"));
  if (state.store && state.opened !== there) {
    graphStore.close(state.store);
    state.store = null;
    state.version = null;
  }
  if (state.opened !== there) state.files++;
  state.opened = there;
  try {
    state.store ??= openGraph(state.root);
  } catch (error) {
    if (!(error instanceof graphStore.GraphIndexUnborn)) throw error;
  }
  const store = state.store;
  if (!store) return { indexExists: false };
  const current = () => answerForVersion(state, store, request);
  return graphStore.withReadCheckpoint(store, check, () => {
    // A folder's two answers check the version again after reading.
    if ("dir" in request) return current();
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
  { op, dir: asked, offset, anchor, enter }: FolderRequest,
  version: number,
) {
  const dir = enter
    ? firstWithChoice(graphStore.currentRollup(store), asked)
    : asked;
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
      graphStore.currentRollup(store),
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
        graphStore.currentRollup(store),
        page.folder,
        store.readCheckpoint,
      );
  const value =
    links ?? (anchor ? { ...page.folder, page: page.page } : page.folder);
  // Never keep a page or attach links to it if a graph write overlapped
  // the read.
  if (graphStore.commandDataVersion(store) !== version)
    return { ...value, snapshot: null };
  if (links) page.links = links;
  if (!cached) remember(state, key, page);
  return { ...value, snapshot: `${threadId}:${state.files}:${version}` };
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
  // A text may be long, and is read again in no time.
  if (request.op !== "file-text") remember(state, key, { result, file });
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
      ...(error instanceof RequestError ? { status: error.status } : {}),
    });
  }
});
