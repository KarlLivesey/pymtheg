// SPDX-License-Identifier: MIT
import { LOCAL_CALLS } from "./link-kinds.js";
import { compare, fileFacts } from "./identity.js";
import {
  applyDecision,
  linkDecider,
  referencedSymbols,
  resolutionFacts,
} from "./analysis.js";
import { count } from "./work.js";
import {
  beforeWrite,
  enterTurnstile,
  failedWrite,
  leaveTurnstile,
  openTurnstile,
  writer,
  type SqliteGraphStore,
} from "./store-connection.js";
import { problemStatus } from "./store-schema.js";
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
import { linkEnd } from "./store-link-ends.js";
import { buildEndIndexes, readCommandSnapshot } from "./store-runs.js";
import * as symbolRows from "./store-symbols.js";
import type {
  ContextFile,
  FactsText,
  FailedFile,
  GraphFile,
  GraphLibrary,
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

export { storedSize } from "./stored-size.js";
export {
  GraphIndexStale,
  GraphIndexTakenOver,
  GraphIndexUnborn,
} from "./store-errors.js";
export {
  close,
  commandDataVersion,
  indexRevision,
  openSqliteGraphStore,
  writeBatch,
  type SqliteGraphStore,
} from "./store-connection.js";
export { storeHooks, storeSettings } from "./store-hooks.js";
export { graphStorage } from "./store-storage.js";
export {
  baselineCommandState,
  baselineCompletionSequence,
  baselineRustToolchainState,
  beginIndexRun,
  claimIndexRun,
  completeGraphCommandState,
  completedAnalysis,
  completionSequence,
  finishIndexRun,
  graphCommandState,
  hasRustToolchainLinks,
  indexedBefore,
  invalidateGraphCommandState,
  lastRustToolchainState,
  publishedCompletion,
  publishedCompletionSequence,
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
/** `filesAt` without each result's symbols and links (`lightFiles`). */
export function lightFilesAt(
  store: SqliteGraphStore,
  paths: readonly string[],
): GraphFile[] {
  store.readCheckpoint?.();
  return fileRows.lightFiles(store.db, paths);
}
/** The stored result of each path as JSON text, decoding no record. */
export function factsTextAt(
  store: SqliteGraphStore,
  paths: readonly string[],
): FactsText[] {
  store.readCheckpoint?.();
  return fileRows.factsText(store.db, paths);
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
/** What the reads of context files need of a store, whatever its layout. */
type ContextStore = Pick<
  SqliteGraphStore,
  "db" | "readCheckpoint" | "decodedContexts"
>;
/** Read only the captured contexts needed to verify a module's inputs. */
export function selectedContexts(
  store: ContextStore,
  paths: string[],
): ContextFile[] {
  if (!paths.length) return [];
  store.readCheckpoint?.();
  return store.db
    .prepare(
      "SELECT body FROM graph_contexts WHERE path IN (SELECT value FROM json_each(?))",
    )
    .all(JSON.stringify(paths))
    .map((row) => JSON.parse(row.body as string) as ContextFile)
    .sort((a, b) => compare(a.path, b.path));
}
export function contexts(store: ContextStore): ContextFile[] {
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
  store.readCheckpoint?.();
  const write = fileRows.contextWrites(store.db, files);
  if (write) storeHooks.transaction(store, write);
}
export function isParseFailure(store: SqliteGraphStore, path: string): boolean {
  store.readCheckpoint?.();
  return fileRows.isParseFailure(store.db, path);
}
export function failedFiles(store: SqliteGraphStore): FailedFile[] {
  store.readCheckpoint?.();
  return fileRows.failedFiles(store.db);
}
type PathWrites = Pick<SqliteGraphStore, "pathWrites">;
/** A point in this connection's path writes (`pathsWrittenSince`). */
export function writeMark(store: PathWrites): number {
  return store.pathWrites.length;
}
/** The paths written by `replaceFile` after `mark`. */
export function pathsWrittenSince(
  store: PathWrites,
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
  early = false,
): void {
  storeHooks.replaceFile(store, file, parseFailure, early);
}
export function replaceFileUnhooked(
  store: SqliteGraphStore,
  file: GraphFile,
  parseFailure = false,
  early = false,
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
    writeFileRows(
      early
        ? { ...file, result: { ...file.result, symbols: [], links: [] } }
        : file,
      facts,
      parseFailure,
      sql,
      (link) => storeHooks.insertLink(store, link, sql),
      () => buildEndIndexes(store),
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
  order?: string,
): GraphLink[] {
  // The capability check and the read describe one database state.
  return snapshot(store, () =>
    linkRows.selectLinkRows(
      writer(store),
      store.fileStatusIndex,
      libraryTable(store),
      where,
      values,
      limit,
      order,
    ),
  );
}
/** Calls in source order: by file, then where the call is written. */
const sourceOrder = "l.file, json_extract(l.body,'$.range.start'), l.id";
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
    `${linkEnd("l.source", "?")}${kind === undefined ? "" : " AND l.kind=?"}`,
    kind === undefined ? [id, id] : [id, id, kind],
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
    `l.id IN (SELECT id FROM graph_links WHERE ${linkEnd("target", "?")}${filter} UNION SELECT link FROM graph_candidates WHERE symbol=?${filter})`,
    kind === undefined ? [id, id, id] : [id, id, kind, id, kind],
  );
}
export function unresolved(store: SqliteGraphStore): GraphLink[] {
  store.readCheckpoint?.();
  return selectLinks(store, "l.resolution='unresolved'");
}
/**
 * Project links whose target, or one of whose several targets, is library unit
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
/** The library paths ending in `member` (`Iterator::next`). */
export function libraryMembers(
  store: SqliteGraphStore,
  member: string,
): Omit<GraphLibrary, "id">[] {
  store.readCheckpoint?.();
  return snapshot(store, () =>
    !libraryTable(store)
      ? []
      : store.db
          .prepare(
            `SELECT DISTINCT ecosystem,unit,symbol,evidence FROM graph_library_targets
             WHERE symbol=? OR substr(symbol,-length(?))=? ORDER BY ecosystem,unit,symbol,evidence`,
          )
          .all(member, `::${member}`, `::${member}`)
          .map((row) => ({
            ecosystem: String(row.ecosystem),
            unit: String(row.unit),
            symbol: String(row.symbol),
            evidence: row.evidence as GraphLibrary["evidence"],
          })),
  );
}
/** Calls answered with a library trait's own method (`dispatch` on the
 * link), in source order. */
export function traitMethodUses(
  store: SqliteGraphStore,
  unit: string,
  symbol: string,
  limit: number,
): GraphLink[] {
  store.readCheckpoint?.();
  symbolRows.queryLimit(limit);
  return snapshot(store, () =>
    !libraryTable(store)
      ? []
      : selectLinks(
          store,
          `l.kind='calls' AND l.id IN (SELECT link FROM graph_library_targets WHERE unit=? AND symbol=?)
           AND json_extract(l.body,'$.data.toolchainLibrary.dispatch') IS NOT NULL`,
          [unit, symbol],
          limit,
          sourceOrder,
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
/** Exact count of the same links as libraryUses. */
export function libraryUseCount(
  store: SqliteGraphStore,
  unit: string,
  symbol: string | undefined,
): number {
  store.readCheckpoint?.();
  return snapshot(store, () =>
    !libraryTable(store) ? 0 : linkRows.libraryUseCount(store.db, unit, symbol),
  );
}
/** Whether this connection's first index runs without the deferred triggers.
 * It has links to decide only after its claim, which dropped them. */
function withoutTriggers(store: SqliteGraphStore): boolean {
  return (
    store.indexRun.state === "written" && !!store.indexRun.triggersDeferred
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
  const decider = linkDecider(
    validationSymbols(store, { resolutions, links: [] }),
    (path) => fileRows.cleanContext(store.db, path),
  );
  const linkIds = new Set(current.map((link) => link.id));
  const decisions = new Map<string, LinkResolution>();
  for (const item of resolutions) {
    if (decisions.has(item.linkId) || !linkIds.has(item.linkId))
      throw Error("Invalid or duplicate link resolution");
    decisions.set(item.linkId, item);
  }
  const desired = current.map((link) =>
    applyDecision(decider, link, decisions.get(link.id)),
  );
  if (!sameLinks(current, desired)) {
    const sql = writer(store);
    inSteps(store, (write) =>
      writeTargets(current, desired, sql, write, withoutTriggers(store)),
    );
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
    validationSymbols(store, result),
    current,
    (path) => fileRows.cleanContext(store.db, path),
  );
  writeAnalysis(store, current, desired);
}
/** The stored symbols a result names, by id; every symbol for a malformed one. */
function validationSymbols(
  store: SqliteGraphStore,
  result: ResolutionResult,
): SymbolReference[] {
  const ids = referencedSymbols(result);
  return ids ? symbolRows.symbolReferences(store.db, ids) : findSymbols(store);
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
    writer(store),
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
    writer(store),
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
    writeAnalysisRows(
      current,
      desired,
      sql,
      write,
      (link) => storeHooks.insertLink(store, link, sql),
      withoutTriggers(store),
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
export function hasFilesUnder(
  store: SqliteGraphStore,
  folder: string,
): boolean {
  store.readCheckpoint?.();
  return fileRows.hasFilesUnder(store.db, folder);
}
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
export const namingContexts = (store: SqliteGraphStore) =>
  fileRows.namingContexts(store.db);
export function contextInventoryUnhooked(
  store: SqliteGraphStore,
): ReturnType<typeof fileRows.contextInventory> {
  return fileRows.contextInventory(store.db);
}
export function counts(store: SqliteGraphStore) {
  return readCounts(store, false).counts;
}

/** Studio starts problem navigation in the same path order as its Problems list. */
export function countsWithFirstProblem(store: SqliteGraphStore) {
  return readCounts(store, true);
}

function readCounts(store: SqliteGraphStore, includeFirstProblem: boolean) {
  store.readCheckpoint?.();
  // One statement keeps every total on the same snapshot while another
  // connection indexes. Count all files by key and scan only problem rows
  // for the two subtotals when the partial index is present.
  const row = store.db
    .prepare(
      `SELECT (SELECT count(*) FROM graph_files) AS files,
         ${includeFirstProblem ? "min(path)" : "NULL"} AS firstProblem,
         count(*) FILTER (WHERE status='failed') AS failed,
         count(*) FILTER (WHERE status='partial') AS partial,
         (SELECT count(*) FROM graph_symbols) AS symbols,
         (SELECT count(*) FROM graph_links) AS links,
         (SELECT count(*) FROM graph_links WHERE resolution='unresolved') AS unresolved,
         (SELECT count(*) FROM graph_links WHERE resolution='library') AS library
       FROM graph_files WHERE ${problemStatus}`,
    )
    .get()!;
  const counts = {
    files: Number(row.files),
    symbols: Number(row.symbols),
    links: Number(row.links),
    failed: Number(row.failed),
    partial: Number(row.partial),
    unresolved: Number(row.unresolved),
    library: Number(row.library),
  };
  return {
    counts,
    ...(typeof row.firstProblem === "string" && {
      firstProblem: row.firstProblem,
    }),
  };
}
export function toolchainLinkCounts(
  store: SqliteGraphStore,
  module: string,
): ReturnType<typeof linkRows.toolchainCounts> {
  return linkRows.toolchainCounts(moduleLinks(store, module));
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
/** Each declaration's name, kind, file and doc comment, streamed. */
export function symbolWordRows(store: SqliteGraphStore) {
  store.readCheckpoint?.();
  return symbolRows.symbolWordRows(store.db);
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
  under?: string,
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.namedSymbols(store.db, name, limit, under);
}
export function namedSymbolsWith(
  store: SqliteGraphStore,
  name: string,
  fragment: string,
  limit: number,
): GraphSymbol[] {
  store.readCheckpoint?.();
  return symbolRows.namedSymbolsWith(store.db, name, fragment, limit);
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
  // Where each is written: a preview is the file's first links.
  return selectLinks(store, "l.file=?", [path], limit, sourceOrder);
}
/** `callees`: the outgoing calls, and those through a local or a parameter. */
type CallSelection = "incoming" | "outgoing" | "callees" | "first-per-target";
export function callLinks(
  store: SqliteGraphStore,
  id: string,
  direction: CallSelection,
  limit: number,
): GraphLink[] {
  store.readCheckpoint?.();
  return storeHooks.callLinks(store, id, direction, limit);
}
export function callLinksUnhooked(
  store: SqliteGraphStore,
  id: string,
  direction: CallSelection,
  limit: number,
): GraphLink[] {
  symbolRows.queryLimit(limit);
  // A route needs only the first call reaching each destination. Keep a
  // multi-target call if it is first for any member, with its full set.
  if (direction === "first-per-target")
    return selectLinks(
      store,
      `l.id IN (SELECT id FROM (
        SELECT l.id, row_number() OVER (
          PARTITION BY coalesce(l.target,c.symbol) ORDER BY ${sourceOrder}
        ) AS position
        FROM graph_links l LEFT JOIN graph_candidates c ON c.link=l.id AND l.target IS NULL
        WHERE ${linkEnd("l.source", "?")} AND l.kind='calls' AND (l.target IS NOT NULL OR c.symbol IS NOT NULL)
      ) WHERE position=1)`,
      [id, id],
      limit,
      sourceOrder,
    );
  return direction !== "incoming"
    ? selectLinks(
        store,
        `${linkEnd("l.source", "?")} AND l.kind IN ('calls'${direction === "callees" ? `,'${LOCAL_CALLS}'` : ""})`,
        [id, id],
        limit,
        sourceOrder,
      )
    : selectLinks(
        store,
        `l.id IN (SELECT id FROM graph_links WHERE ${linkEnd("target", "?")} AND kind='calls' UNION SELECT link FROM graph_candidates WHERE symbol=? AND kind='calls')`,
        [id, id, id],
        limit,
        sourceOrder,
      );
}
/** Links to symbol `id` (its target, or one of its set of targets) of
 * `kinds`, every kind when omitted, in source order. */
export function incomingLinks(
  store: SqliteGraphStore,
  id: string,
  kinds: readonly string[] | undefined,
  limit: number,
): GraphLink[] {
  store.readCheckpoint?.();
  symbolRows.queryLimit(limit);
  const filter = kinds
    ? ` AND kind IN (${kinds.map(() => "?").join(",")})`
    : "";
  const values = [id, ...(kinds ?? [])];
  return selectLinks(
    store,
    `l.id IN (SELECT id FROM graph_links WHERE ${linkEnd("target", "?")}${filter} UNION SELECT link FROM graph_candidates WHERE symbol=?${filter})`,
    [id, ...values, ...values],
    limit,
    sourceOrder,
  );
}
/** Exact counts by kind of the links incomingLinks returns. */
export function incomingLinkCounts(
  store: SqliteGraphStore,
  id: string,
  kinds?: readonly string[],
): Record<string, number> {
  store.readCheckpoint?.();
  return linkRows.incomingLinkCounts(store.db, id, kinds);
}
/** Exact count of a symbol's incoming calls, the same rows as
 * callLinks(id, "incoming"). Counting only; no link bodies are decoded. */
export function incomingCallCount(store: SqliteGraphStore, id: string): number {
  store.readCheckpoint?.();
  return linkRows.incomingCallCount(store.db, id);
}
/** Stream only unresolved rows (calls, or `kinds`; every kind when
 * undefined) with a relevant spelling or explicit
 * target hint for any of `targets` (one scan), with the indexes of the
 * targets each is relevant to. SQL is a broad prefilter; the caller must
 * classify the stored evidence. */
export function* unresolvedCallHints(
  store: SqliteGraphStore,
  targets: readonly GraphSymbol[],
  kinds: readonly string[] | undefined = ["calls"],
  wanted?: (index: number) => boolean,
): Generator<{ link: GraphLink; targets: number[] }> {
  store.readCheckpoint?.();
  for (const row of linkRows.unresolvedCallHintIds(store.db, targets, kinds)) {
    store.readCheckpoint?.();
    // A busy target may fill up long before the other targets in this scan.
    // Skip the link lookup and decode once nobody still needs this row.
    const indexes = wanted ? row.targets.filter(wanted) : row.targets;
    if (!indexes.length) continue;
    yield {
      link: selectLinks(store, "l.id=?", [row.id])[0]!,
      targets: indexes,
    };
  }
}
/**
 * C-48 review: runs `read` with `check` called at each of the store's reads
 * it makes, so a cancel during a query is acted on at the next read.
 */
export function withReadCheckpoint<T>(
  store: Pick<SqliteGraphStore, "readCheckpoint">,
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
