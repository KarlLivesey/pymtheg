// SPDX-License-Identifier: MIT
import { compare, fileFacts } from "./identity.js";
import { LinkDecider, resolutionFacts } from "./analysis.js";
import { count } from "./work.js";
import {
  beforeWrite,
  close,
  enterTurnstile,
  failedWrite,
  leaveTurnstile,
  openTurnstile,
  writeBatch,
  writer,
  type SqliteGraphStore,
} from "./store-connection.js";
import * as fileRows from "./store-files.js";
import { storeHooks } from "./store-hooks.js";
import {
  insertLinkRows,
  sameLinks,
  writeAnalysisRows,
  writeFileRows,
  writeTargets,
  type Sql,
} from "./store-link-writes.js";
import * as linkRows from "./store-links.js";
import {
  beginIndexRun,
  claimIndexRun,
  completedAnalysis,
  finishIndexRun,
  indexedBefore,
  readCommandSnapshot,
  unfinishedIndexRun,
  verifyIndexCapture,
} from "./store-runs.js";
import * as symbolRows from "./store-symbols.js";
import type {
  ContextFile,
  GraphStorage,
  FailedFile,
  GraphFile,
  GraphLink,
  GraphSymbol,
  SymbolQuery,
  SymbolReference,
  ValidatedAnalysis,
  LinkResolution,
  Neighbourhood,
  ResolutionResult,
  ResolutionFile,
} from "./types.js";

export { storedSize } from "./store-files.js";
export { GraphIndexStale, GraphIndexTakenOver } from "./store-errors.js";
export {
  close,
  commandDataVersion,
  openSqliteGraphStore,
  writeBatch,
  type SqliteGraphStore,
} from "./store-connection.js";
export { storeHooks, storeSettings } from "./store-hooks.js";
export {
  baselineCommandState,
  baselineRustToolchainState,
  beginIndexRun,
  claimIndexRun,
  completeGraphCommandState,
  completedAnalysis,
  finishIndexRun,
  graphCommandState,
  hasRustToolchainLinks,
  indexedBefore,
  invalidateGraphCommandState,
  lastRustToolchainState,
  readCommandSnapshot,
  unfinishedIndexRun,
  verifiedCommandState,
  verifyIndexCapture,
} from "./store-runs.js";

// The SQLite graph store's reads and writes, as functions of its state
// (`SqliteGraphStore`). Opening, transactions and index-run ownership are
// in store-connection.ts and store-runs.ts; the queries and row writes are
// plain functions of the database (store-files.ts, store-symbols.ts,
// store-links.ts, store-link-writes.ts).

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
    ambiguous: () => ambiguous(store),
    resolveLinks: (resolutions) => resolveLinks(store, resolutions),
    replaceAnalysis: (module, result, validated) =>
      replaceAnalysis(store, module, result, validated),
    neighbourhood: (id, depth, kind) => neighbourhood(store, id, depth, kind),
    close: () => close(store),
  };
}
/**
 * Whether this database has library targets. Until that is known, it is
 * asked inside the read that uses it: a reader opened on a schema-3 graph
 * that another connection migrates sees one database state per read, never
 * a count of library links beside rows read without them.
 */
function libraryTable(store: SqliteGraphStore): boolean {
  return (store.libraryKnown ||= !!store.db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type='table' AND name='graph_library_targets'",
    )
    .get());
}
/** One read snapshot for several statements, unless one is open or not needed. */
function snapshot<T>(store: SqliteGraphStore, read: () => T): T {
  return store.libraryKnown || store.db.isTransaction
    ? read()
    : readCommandSnapshot(store, read);
}
export function files(store: SqliteGraphStore): GraphFile[] {
  store.readCheckpoint?.();
  // One stored body at a time: never every body string and its decoding at once.
  const files: GraphFile[] = [];
  for (const row of store.db
    .prepare("SELECT body FROM graph_files ORDER BY path")
    .iterate())
    files.push(fileRows.decodeFile(row.body as string));
  return files.sort((a, b) => compare(a.path, b.path));
}
export function filesAt(
  store: SqliteGraphStore,
  paths: readonly string[],
): GraphFile[] {
  store.readCheckpoint?.();
  return storeHooks.filesAt(store, paths);
}
export function filesAtUnhooked(
  store: SqliteGraphStore,
  paths: readonly string[],
): GraphFile[] {
  const select = store.db.prepare("SELECT body FROM graph_files WHERE path=?");
  const files: GraphFile[] = [];
  for (const path of [...new Set(paths)].sort(compare)) {
    const row = select.get(path);
    if (row) files.push(fileRows.decodeFile(row.body as string));
  }
  return files;
}
export function resolutionFiles(
  store: SqliteGraphStore,
  linkKinds: readonly string[],
  paths?: readonly string[],
): ResolutionFile[] {
  store.readCheckpoint?.();
  return fileRows.resolutionFiles(store.db, linkKinds, paths);
}
/** Path, module and status of every stored file, without decoding records. */
export function fileSummaries(
  store: SqliteGraphStore,
): ReturnType<typeof fileRows.fileSummaries> {
  store.readCheckpoint?.();
  return fileRows.fileSummaries(store.db);
}
export function getFile(
  store: SqliteGraphStore,
  path: string,
): GraphFile | undefined {
  store.readCheckpoint?.();
  return fileRows.readFile(store.db, path);
}
export function contexts(store: SqliteGraphStore): ContextFile[] {
  store.readCheckpoint?.();
  const bodies = store.db
    .prepare("SELECT body FROM graph_contexts ORDER BY path")
    .all()
    .map((row) => row.body as string);
  const retained = new Set(bodies);
  for (const body of store.decodedContexts.keys())
    if (!retained.has(body)) store.decodedContexts.delete(body);
  return bodies
    .map((body) => {
      let file = store.decodedContexts.get(body);
      if (!file) {
        file = JSON.parse(body) as ContextFile;
        store.decodedContexts.set(body, file);
      }
      return structuredClone(file);
    })
    .sort((a, b) => compare(a.path, b.path));
}
export function replaceContexts(
  store: SqliteGraphStore,
  files: readonly ContextFile[],
): void {
  storeHooks.replaceContexts(store, files);
}
export function replaceContextsUnhooked(
  store: SqliteGraphStore,
  files: readonly ContextFile[],
): void {
  const previous = new Map(
    contexts(store).map((file) => [file.path, JSON.stringify(file)]),
  );
  const desired = new Map(
    files.map((file) => [file.path, JSON.stringify(file)]),
  );
  if (desired.size !== files.length) throw Error("Duplicate context file");
  const changed = [...desired].filter(
    ([path, body]) => previous.get(path) !== body,
  );
  const removed = [...previous.keys()].filter((path) => !desired.has(path));
  if (!changed.length && !removed.length) return;
  storeHooks.transaction(store, () => {
    const remove = store.db.prepare("DELETE FROM graph_contexts WHERE path=?");
    const insert = store.db.prepare(
      "INSERT INTO graph_contexts VALUES (?,?) ON CONFLICT(path) DO UPDATE SET body=excluded.body",
    );
    for (const path of removed) remove.run(path);
    for (const [path, body] of changed) insert.run(path, body);
  });
}
export function isParseFailure(store: SqliteGraphStore, path: string): boolean {
  store.readCheckpoint?.();
  return fileRows.isParseFailure(store.db, path);
}
export function failedFiles(store: SqliteGraphStore): FailedFile[] {
  store.readCheckpoint?.();
  return fileRows.failedFiles(store.db);
}
/** A point in this connection's path writes (`pathsWrittenSince`). */
export function writeMark(store: SqliteGraphStore): number {
  return store.pathWrites.length;
}
/** The paths written by `replaceFile` after `mark`. */
export function pathsWrittenSince(
  store: SqliteGraphStore,
  mark: number,
): Set<string> {
  return new Set(store.pathWrites.slice(mark));
}
/** Each path's symbols, as `findSymbols({ file })` returns them. */
export function symbolsOfFiles(
  store: SqliteGraphStore,
  paths: readonly string[],
): Map<string, GraphSymbol[]> {
  store.readCheckpoint?.();
  return fileRows.symbolsOfFiles(store.db, paths);
}
export function replaceFile(
  store: SqliteGraphStore,
  file: GraphFile,
  parseFailure = false,
): void {
  storeHooks.replaceFile(store, file, parseFailure);
}
export function replaceFileUnhooked(
  store: SqliteGraphStore,
  file: GraphFile,
  parseFailure = false,
): void {
  store.pathWrites.push(file.path);
  let facts: ReturnType<typeof fileFacts>;
  try {
    fileRows.validateFile(file);
    facts = fileFacts(store.projectId, file);
  } catch (error) {
    failedWrite(store);
    throw error;
  }
  const sql = writer(store);
  count("store.filesWritten");
  count("store.symbolRowsWritten", facts.symbols.length);
  storeHooks.transaction(store, () => {
    writeFileRows(file, facts, parseFailure, sql, (link) =>
      storeHooks.insertLink(store, link, sql),
    );
  });
}
export function insertLinkUnhooked(
  store: SqliteGraphStore,
  link: GraphLink,
  sql: Sql,
): void {
  insertLinkRows(link, sql);
}
export function removeFile(store: SqliteGraphStore, path: string): void {
  storeHooks.removeFile(store, path);
}
export function removeFileUnhooked(
  store: SqliteGraphStore,
  path: string,
): void {
  count("store.filesRemoved");
  const remove = () =>
    store.db.prepare("DELETE FROM graph_files WHERE path=?").run(path);
  // A write of an index run carries or checks its mark.
  if (store.indexRun.state !== "idle") storeHooks.transaction(store, remove);
  else {
    beforeWrite(store);
    const entered = enterTurnstile(store);
    try {
      remove();
    } finally {
      if (entered) leaveTurnstile(store);
    }
  }
}
export function findSymbols(
  store: SqliteGraphStore,
  query: SymbolQuery = {},
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.findSymbols(store.db, query);
}
export function symbolReferences(
  store: SqliteGraphStore,
  ids: ReadonlySet<string>,
): SymbolReference[] {
  store.readCheckpoint?.();
  return symbolRows.symbolReferences(store.db, ids);
}
function selectLinks(
  store: SqliteGraphStore,
  where = "",
  values: string[] = [],
  limit?: number,
): GraphLink[] {
  // The capability check and the read describe one database state.
  return snapshot(store, () =>
    linkRows.selectLinkRows(
      store.db,
      store.fileStatusIndex,
      libraryTable(store),
      where,
      values,
      limit,
    ),
  );
}
export function links(store: SqliteGraphStore): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store);
}
/** One module's parsed links, as links() reports them. */
export function moduleLinks(
  store: SqliteGraphStore,
  module: string,
): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store, "l.module=? AND l.origin='parse'", [module]);
}
export function outgoing(
  store: SqliteGraphStore,
  id: string,
  kind?: string,
): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(
    store,
    `l.source=?${kind === undefined ? "" : " AND l.kind=?"}`,
    kind === undefined ? [id] : [id, kind],
  );
}
export function incoming(
  store: SqliteGraphStore,
  id: string,
  kind?: string,
): GraphLink[] {
  store.readCheckpoint?.();
  const filter = kind === undefined ? "" : " AND kind=?";
  return selectLinks(
    store,
    `l.id IN (SELECT id FROM graph_links WHERE target=?${filter} UNION SELECT link FROM graph_candidates WHERE symbol=?${filter})`,
    kind === undefined ? [id, id] : [id, kind, id, kind],
  );
}
export function unresolved(store: SqliteGraphStore): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store, "l.resolution='unresolved'");
}
export function ambiguous(store: SqliteGraphStore): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store, "l.resolution='ambiguous'");
}
/**
 * Project links whose target, or one of whose candidates, is library unit
 * `unit` (any ecosystem), or exactly symbol `symbol` in it.
 */
export function libraryUses(
  store: SqliteGraphStore,
  unit: string,
  symbol: string | undefined,
  limit: number,
) {
  store.readCheckpoint?.();
  symbolRows.queryLimit(limit);
  return snapshot(store, () =>
    !libraryTable(store)
      ? []
      : selectLinks(
          store,
          `l.id IN (SELECT link FROM graph_library_targets WHERE unit=?${symbol === undefined ? "" : " AND symbol=?"})`,
          symbol === undefined ? [unit] : [unit, symbol],
          limit,
        ),
  );
}
/** Whether any link targets library unit `unit` of this ecosystem. */
export function hasLibraryUnit(
  store: SqliteGraphStore,
  unit: string,
  ecosystem: string,
): boolean {
  store.readCheckpoint?.();
  return snapshot(
    store,
    () =>
      libraryTable(store) &&
      !!store.db
        .prepare(
          "SELECT 1 FROM graph_library_targets WHERE unit=? AND ecosystem=? LIMIT 1",
        )
        .get(unit, ecosystem),
  );
}
/** Exact counts of the same links as libraryUses, by class. */
export function libraryUseCounts(
  store: SqliteGraphStore,
  unit: string,
  symbol: string | undefined,
): { library: number; candidateSet: number } {
  store.readCheckpoint?.();
  return snapshot(store, () =>
    !libraryTable(store)
      ? { library: 0, candidateSet: 0 }
      : linkRows.libraryUseCounts(store.db, unit, symbol),
  );
}
/**
 * C-37: a write of many rows, one module's resolution, as steps of one
 * link each. Inside a batch scope (under the write-ahead log, with the
 * turnstile) each step is one write of the batches, which commit at the
 * row budget, so no transaction of a run holds the write lock for more
 * than about one batch. Otherwise every step shares one transaction, as
 * before.
 */
function inSteps(
  store: SqliteGraphStore,
  writes: (write: (step: () => void) => void) => void,
): void {
  beforeWrite(store);
  if (store.batching && store.writeAheadLog && openTurnstile(store))
    writes((step) => storeHooks.transaction(store, step));
  else storeHooks.transaction(store, () => writes((step) => step()));
}
export function resolveLinks(
  store: SqliteGraphStore,
  resolutions: readonly LinkResolution[],
): void {
  const current = links(store);
  const decider = new LinkDecider(findSymbols(store), (path) =>
    fileRows.cleanContext(store.db, path),
  );
  const linkIds = new Set(current.map((link) => link.id));
  const decisions = new Map<string, LinkResolution>();
  for (const item of resolutions) {
    if (decisions.has(item.linkId) || !linkIds.has(item.linkId))
      throw Error("Invalid or duplicate link resolution");
    decisions.set(item.linkId, item);
  }
  const desired = current.map((link) =>
    decider.decide(link, decisions.get(link.id)),
  );
  if (!sameLinks(current, desired)) {
    const sql = writer(store);
    inSteps(store, (write) => writeTargets(current, desired, sql, write));
  }
}
export function replaceAnalysis(
  store: SqliteGraphStore,
  module: string,
  result: ResolutionResult,
  validated?: ValidatedAnalysis,
): void {
  storeHooks.replaceAnalysis(store, module, result, validated);
}
export function replaceAnalysisUnhooked(
  store: SqliteGraphStore,
  module: string,
  result: ResolutionResult,
  validated?: ValidatedAnalysis,
): void {
  if (validated)
    return writeAnalysis(store, validated.current, validated.desired);
  const current = analysisLinks(store, module);
  const desired = resolutionFacts(
    store.projectId,
    module,
    result,
    (path) => fileRows.readFile(store.db, path),
    findSymbols(store),
    current,
    (path) => fileRows.cleanContext(store.db, path),
  );
  writeAnalysis(store, current, desired);
}
/** Every link of one module, parsed and added, as links() reports them. */
export function analysisLinks(
  store: SqliteGraphStore,
  module: string,
): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store, "l.module=?", [module]);
}
export function analysisLinksAt(
  store: SqliteGraphStore,
  module: string,
  paths: ReadonlySet<string>,
): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store, linkRows.linksAt, [
    JSON.stringify([...paths]),
    module,
  ]);
}
/**
 * One module's parsed links as a resolver receives them: unresolved, with
 * no target, candidates or library targets, so none of those rows is read.
 * Each is the record moduleLinks() returns, with those fields cleared.
 */
export function moduleInputLinks(
  store: SqliteGraphStore,
  module: string,
): GraphLink[] {
  store.readCheckpoint?.();
  return linkRows.selectModuleInputLinks(
    store.db,
    store.fileStatusIndex,
    "l.module=?",
    [module],
  );
}
export function moduleInputLinksAt(
  store: SqliteGraphStore,
  module: string,
  paths: ReadonlySet<string>,
): GraphLink[] {
  store.readCheckpoint?.();
  return linkRows.selectModuleInputLinks(
    store.db,
    store.fileStatusIndex,
    linkRows.linksAt,
    [JSON.stringify([...paths]), module],
  );
}
/** Writes only the rows of `desired` that differ from `current`. */
function writeAnalysis(
  store: SqliteGraphStore,
  current: readonly GraphLink[],
  desired: readonly GraphLink[],
): void {
  count("store.linksCompared", current.length);
  if (sameLinks(current, desired)) return;
  const sql = writer(store);
  inSteps(store, (write) => {
    writeAnalysisRows(current, desired, sql, write, (link) =>
      storeHooks.insertLink(store, link, sql),
    );
  });
}
export function neighbourhood(
  store: SqliteGraphStore,
  id: string,
  depth: number,
  kind?: string,
): Neighbourhood {
  store.readCheckpoint?.();
  return linkRows.neighbourhood(
    store.db,
    (linkId) => selectLinks(store, "l.id=?", [linkId])[0]!,
    id,
    depth,
    kind,
  );
}
/** Command preflight reads metadata without returning source text or parse facts. */
export function fileInventory(
  store: SqliteGraphStore,
  path?: string,
): ReturnType<typeof fileRows.fileInventory> {
  store.readCheckpoint?.();
  return fileRows.fileInventory(store.db, path);
}
export function contextInventory(
  store: SqliteGraphStore,
): ReturnType<typeof fileRows.contextInventory> {
  store.readCheckpoint?.();
  return storeHooks.contextInventory(store);
}
export function contextInventoryUnhooked(
  store: SqliteGraphStore,
): ReturnType<typeof fileRows.contextInventory> {
  return fileRows.contextInventory(store.db);
}
export function counts(store: SqliteGraphStore) {
  store.readCheckpoint?.();
  const count = (table: string, where = "") =>
    Number(
      store.db.prepare(`SELECT count(*) AS n FROM ${table} ${where}`).get()!.n,
    );
  // Every class from one database state.
  return snapshot(store, () => ({
    files: count("graph_files"),
    symbols: count("graph_symbols"),
    links: count("graph_links"),
    failed: count("graph_files", "WHERE status='failed'"),
    partial: count("graph_files", "WHERE status='partial'"),
    unresolved: count("graph_links", "WHERE resolution='unresolved'"),
    ambiguous: count("graph_links", "WHERE resolution='ambiguous'"),
    library: count("graph_links", "WHERE resolution='library'"),
  }));
}
/**
 * C-43 (Sol review of 3d7fe37e, item 8): the toolchain answers the stored
 * links hold, so counts describe what was applied, never what was offered
 * and then withdrawn: upgrades by selection label, and confirmations.
 */
export function toolchainLinkCounts(
  store: SqliteGraphStore,
  module: string,
): {
  upgradedSeen: number;
  upgradedNoneSeen: number;
  confirmed: number;
} {
  store.readCheckpoint?.();
  const out = { upgradedSeen: 0, upgradedNoneSeen: 0, confirmed: 0 };
  for (const link of moduleLinks(store, module)) {
    const record = (
      link.data as
        | {
            toolchain?: {
              origin?: string;
              from?: string;
              selection?: string;
            };
          }
        | null
        | undefined
    )?.toolchain;
    if (record?.origin !== "toolchain") continue;
    if (record.from === "definite") out.confirmed++;
    else if (record.selection === "seen") out.upgradedSeen++;
    else out.upgradedNoneSeen++;
  }
  return out;
}
export function getSymbol(
  store: SqliteGraphStore,
  id: string,
): GraphSymbol | undefined {
  store.readCheckpoint?.();
  return symbolRows.getSymbol(store.db, id);
}
export function searchSymbols(
  store: SqliteGraphStore,
  text: string,
  limit: number,
  caseSensitive = false,
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.searchSymbols(store.db, text, limit, caseSensitive);
}
export function fileSnapshot(
  store: SqliteGraphStore,
  path: string,
): { text: string; hash: string } | undefined {
  store.readCheckpoint?.();
  return fileRows.fileSnapshot(store.db, path);
}
export function symbolsAt(
  store: SqliteGraphStore,
  file: string,
  start: number,
  end: number,
  point: boolean,
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.symbolsAt(store.db, file, start, end, point);
}
export function hasFile(store: SqliteGraphStore, path: string): boolean {
  store.readCheckpoint?.();
  return storeHooks.hasFile(store, path);
}
export function hasFileUnhooked(
  store: SqliteGraphStore,
  path: string,
): boolean {
  return !!store.db
    .prepare("SELECT path FROM graph_files WHERE path=?")
    .get(path);
}
export function namedSymbols(
  store: SqliteGraphStore,
  name: string,
  limit: number,
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.namedSymbols(store.db, name, limit);
}
export function symbolsForFile(
  store: SqliteGraphStore,
  path: string,
  limit: number,
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.symbolsForFile(store.db, path, limit);
}
export function linksForFile(
  store: SqliteGraphStore,
  path: string,
  limit?: number,
): GraphLink[] {
  store.readCheckpoint?.();
  if (limit !== undefined) symbolRows.queryLimit(limit);
  return selectLinks(store, "l.file=?", [path], limit);
}
export function callLinks(
  store: SqliteGraphStore,
  id: string,
  direction: "incoming" | "outgoing",
  limit: number,
): GraphLink[] {
  store.readCheckpoint?.();
  return storeHooks.callLinks(store, id, direction, limit);
}
export function callLinksUnhooked(
  store: SqliteGraphStore,
  id: string,
  direction: "incoming" | "outgoing",
  limit: number,
): GraphLink[] {
  symbolRows.queryLimit(limit);
  return direction === "outgoing"
    ? selectLinks(store, "l.source=? AND l.kind='calls'", [id], limit)
    : selectLinks(
        store,
        "l.id IN (SELECT id FROM graph_links WHERE target=? AND kind='calls' UNION SELECT link FROM graph_candidates WHERE symbol=? AND kind='calls')",
        [id, id],
        limit,
      );
}
/** Exact counts of a symbol's incoming calls by class, the same rows as
 * callLinks(id, "incoming"): definite (a target) and candidate set (no
 * target, with candidates). Counting only; no link bodies are decoded. */
export function incomingCallCounts(
  store: SqliteGraphStore,
  id: string,
): { definite: number; candidateSet: number } {
  store.readCheckpoint?.();
  return linkRows.incomingCallCounts(store.db, id);
}
/** Stream only unresolved call rows with a relevant spelling or explicit target hint.
 * SQL is a broad prefilter; the caller must classify the stored evidence. */
export function* unresolvedCallHints(
  store: SqliteGraphStore,
  target: GraphSymbol,
): Generator<GraphLink> {
  store.readCheckpoint?.();
  for (const id of linkRows.unresolvedCallHintIds(store.db, target))
    yield selectLinks(store, "l.id=?", [id])[0]!;
}
/**
 * C-48 review: runs `read` with `check` called at each of the store's reads
 * it makes, so a cancel during a query is acted on at the next read.
 */
export function withReadCheckpoint<T>(
  store: SqliteGraphStore,
  check: () => void,
  read: () => T,
): T {
  const previous = store.readCheckpoint;
  store.readCheckpoint = check;
  try {
    return read();
  } finally {
    store.readCheckpoint = previous;
  }
}
