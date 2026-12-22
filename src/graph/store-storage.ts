// SPDX-License-Identifier: MIT
import {
  close,
  commandDataVersion,
  writeBatch,
  type SqliteGraphStore,
} from "./store-connection.js";
import {
  beginIndexRun,
  buildLinkIndexes,
  claimIndexRun,
  completedAnalysis,
  finishIndexRun,
  indexedBefore,
  unfinishedIndexRun,
  verifyIndexCapture,
} from "./store-runs.js";
import {
  analysisLinks,
  analysisLinksAt,
  contexts,
  counts,
  failedFiles,
  files,
  factsTextAt,
  filesAt,
  fileSummaries,
  lightFilesAt,
  findSymbols,
  getFile,
  incoming,
  isParseFailure,
  links,
  moduleInputLinks,
  moduleInputLinksAt,
  moduleLinks,
  neighbourhood,
  outgoing,
  pathsWrittenSince,
  removeFile,
  replaceAnalysis,
  replaceContexts,
  replaceFile,
  resolutionFiles,
  resolveLinks,
  symbolReferences,
  symbolsOfFiles,
  unresolved,
  writeMark,
} from "./store-today.js";
import type { GraphStorage } from "./types.js";

/**
 * Share counts between the index report and its command metadata. SQLite's
 * data_version tracks commits by other connections, total_changes tracks
 * writes on this one. Never keep a count from a transaction that may roll
 * back. Read the counters first so a concurrent commit forces a recount.
 */
export function indexCounts<Counts>(
  store: Pick<SqliteGraphStore, "db" | "readCheckpoint">,
  counts: () => Counts,
) {
  let last: { version: number; changes: number; counts: Counts } | undefined;
  return () => {
    if (store.db.isTransaction) return counts();
    const version = commandDataVersion(store);
    const changes = Number(
      store.db.prepare("SELECT total_changes() AS n").get()!.n,
    );
    if (last?.version === version && last.changes === changes) {
      store.readCheckpoint?.();
      return last.counts;
    }
    last = { version, changes, counts: counts() };
    return last.counts;
  };
}

/**
 * The store as the indexer's `GraphStorage`: each operation is the store
 * function of the same name applied to `store`.
 */
export function graphStorage(store: SqliteGraphStore): GraphStorage {
  return {
    projectId: store.projectId,
    independentReads: store.independentReads,
    files: () => files(store),
    getFile: (path) => getFile(store, path),
    filesAt: (paths) => filesAt(store, paths),
    factsTextAt: (paths) => factsTextAt(store, paths),
    lightFilesAt: (paths) => lightFilesAt(store, paths),
    resolutionFiles: (linkKinds, paths) =>
      resolutionFiles(store, linkKinds, paths),
    writeMark: () => writeMark(store),
    pathsWrittenSince: (mark) => pathsWrittenSince(store, mark),
    symbolsOfFiles: (paths) => symbolsOfFiles(store, paths),
    fileSummaries: () => fileSummaries(store),
    moduleLinks: (module) => moduleLinks(store, module),
    moduleInputLinks: (module) => moduleInputLinks(store, module),
    analysisLinks: (module) => analysisLinks(store, module),
    analysisLinksAt: (module, paths) => analysisLinksAt(store, module, paths),
    moduleInputLinksAt: (module, paths) =>
      moduleInputLinksAt(store, module, paths),
    counts: () => counts(store),
    writesWithoutLog: () => store.writesWithoutLog,
    contexts: () => contexts(store),
    replaceContexts: (contextFiles) => replaceContexts(store, contextFiles),
    isParseFailure: (path) => isParseFailure(store, path),
    unfinishedIndexRun: () => unfinishedIndexRun(store),
    beginIndexRun: () => beginIndexRun(store),
    claimIndexRun: () => claimIndexRun(store),
    buildLinkIndexes: () => buildLinkIndexes(store),
    verifyIndexCapture: (verify) => verifyIndexCapture(store, verify),
    indexedBefore: () => indexedBefore(store),
    completedAnalysis: () => completedAnalysis(store),
    finishIndexRun: (incomplete, completed) =>
      finishIndexRun(store, incomplete, completed),
    writeBatch: (action) => writeBatch(store, action),
    failedFiles: () => failedFiles(store),
    replaceFile: (file, parseFailure, early) =>
      replaceFile(store, file, parseFailure, early),
    removeFile: (path) => removeFile(store, path),
    findSymbols: (query) => findSymbols(store, query),
    symbolReferences: (ids) => symbolReferences(store, ids),
    links: () => links(store),
    outgoing: (id, kind) => outgoing(store, id, kind),
    incoming: (id, kind) => incoming(store, id, kind),
    unresolved: () => unresolved(store),
    resolveLinks: (resolutions) => resolveLinks(store, resolutions),
    replaceAnalysis: (module, result, validated) =>
      replaceAnalysis(store, module, result, validated),
    neighbourhood: (id, depth, kind) => neighbourhood(store, id, depth, kind),
    close: () => close(store),
  };
}
