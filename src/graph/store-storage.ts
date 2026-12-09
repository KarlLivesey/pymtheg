// SPDX-License-Identifier: MIT
import {
  close,
  writeBatch,
  type SqliteGraphStore,
} from "./store-connection.js";
import {
  beginIndexRun,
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
} from "./store.js";
import type { GraphStorage } from "./types.js";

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
    verifyIndexCapture: (verify) => verifyIndexCapture(store, verify),
    indexedBefore: () => indexedBefore(store),
    completedAnalysis: () => completedAnalysis(store),
    finishIndexRun: (incomplete, completed) =>
      finishIndexRun(store, incomplete, completed),
    writeBatch: (action) => writeBatch(store, action),
    failedFiles: () => failedFiles(store),
    replaceFile: (file, parseFailure) => replaceFile(store, file, parseFailure),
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
