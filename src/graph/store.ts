// SPDX-License-Identifier: MIT
// The code graph's store as the rest of Pymtheg uses it: its reads, the
// storage an index run writes through, and the records of that run.
export { atSyntaxLevel } from "./numbered/read.js";
export * from "./numbered/reads.js";
export {
  baselineState,
  beginIndexRun,
  claimIndexRun,
  completeGraphCommandState,
  finishedState,
  finishIndexRun,
  invalidateGraphCommandState,
  readCommandSnapshot,
  verifyIndexCapture,
} from "./numbered/index-run.js";
export { linkSites, type LinkSite } from "./numbered/link-sites.js";
export {
  problemFilesUnder,
  problemsUnder,
  usedDeclarations,
} from "./numbered/read-folder.js";
export {
  linksOutOfSight,
  usersOfNames,
  namedTies,
  tiedFiles,
  type NamedTie,
  type TieDirection,
} from "./numbered/read-ties.js";
export {
  forgetOldMessages,
  holdsOldMessages,
} from "./numbered/old-messages.js";
export { numberedStorage as graphStorage } from "./numbered/storage.js";
export { stopPoints, type StopPoint } from "./numbered/stop-points.js";
export {
  closeNumberedStore as close,
  openNumberedStore as openSqliteGraphStore,
  type NumberedStore as SqliteGraphStore,
} from "./numbered/store.js";
export { commandDataVersion, indexRevision } from "./store-connection.js";
export {
  GraphIndexStale,
  GraphIndexTakenOver,
  GraphIndexUnborn,
} from "./store-errors.js";
export { storeSettings } from "./store-hooks.js";
export {
  baselineCommandState,
  baselineCompletionSequence,
  baselineRustToolchainState,
  completionSequence,
  graphCommandState,
  lastRustToolchainState,
  publishedCompletion,
  publishedCompletionSequence,
  publishedToolchain,
  unfinishedIndexRun,
  verifiedCommandState,
} from "./store-runs.js";
export { withReadCheckpoint } from "./store-today.js";
export type { SymbolWords } from "./store-symbols.js";
