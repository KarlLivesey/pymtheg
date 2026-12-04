// SPDX-License-Identifier: MIT
import { compare, fileFacts } from "./identity.js";
import { LinkDecider, resolutionFacts } from "./analysis.js";
import { count } from "./work.js";
import {
  cleanContext,
  contextInventory,
  decodeFile,
  failedFiles,
  fileInventory,
  fileSnapshot,
  fileSummaries,
  isParseFailure,
  readFile,
  resolutionFiles,
  symbolsOfFiles,
  validateFile,
} from "./store-files.js";
import {
  insertLinkRows,
  sameLinks,
  writeAnalysisRows,
  writeFileRows,
  writeTargets,
  type Sql,
} from "./store-link-writes.js";
import {
  incomingCallCounts,
  libraryUseCounts,
  linksAt,
  neighbourhood,
  selectLinkRows,
  selectModuleInputLinks,
  unresolvedCallHintIds,
} from "./store-links.js";
import { GraphStoreRuns } from "./store-runs.js";
import {
  findSymbols,
  getSymbol,
  namedSymbols,
  queryLimit,
  searchSymbols,
  symbolReferences,
  symbolsAt,
  symbolsForFile,
} from "./store-symbols.js";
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

/**
 * The SQLite graph store: the graph's reads and writes. The connection,
 * transactions and index-run ownership are in `GraphStoreConnection`
 * (store-connection.ts) and `GraphStoreRuns` (store-runs.ts); the queries
 * and row writes are plain functions of the database (store-files.ts,
 * store-symbols.ts, store-links.ts, store-link-writes.ts).
 */
export class SqliteGraphStore extends GraphStoreRuns implements GraphStorage {
  /** files, getFile, filesAt, findSymbols, links and moduleLinks decode fresh records every call. */
  readonly independentReads = true as const;
  private readonly decodedContexts = new Map<string, ContextFile>();
  /**
   * Whether this database has library targets. Until that is known, it is
   * asked inside the read that uses it: a reader opened on a schema-3 graph
   * that another connection migrates sees one database state per read, never
   * a count of library links beside rows read without them.
   */
  private libraryTable(): boolean {
    return (this.libraryKnown ||= !!this.db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='graph_library_targets'",
      )
      .get());
  }
  /** One read snapshot for several statements, unless one is open or not needed. */
  private snapshot<T>(read: () => T): T {
    return this.libraryKnown || this.db.isTransaction
      ? read()
      : this.readCommandSnapshot(read);
  }
  files(): GraphFile[] {
    // One stored body at a time: never every body string and its decoding at once.
    const files: GraphFile[] = [];
    for (const row of this.db
      .prepare("SELECT body FROM graph_files ORDER BY path")
      .iterate())
      files.push(decodeFile(row.body as string));
    return files.sort((a, b) => compare(a.path, b.path));
  }
  filesAt(paths: readonly string[]): GraphFile[] {
    const select = this.db.prepare("SELECT body FROM graph_files WHERE path=?");
    const files: GraphFile[] = [];
    for (const path of [...new Set(paths)].sort(compare)) {
      const row = select.get(path);
      if (row) files.push(decodeFile(row.body as string));
    }
    return files;
  }
  resolutionFiles(
    linkKinds: readonly string[],
    paths?: readonly string[],
  ): ResolutionFile[] {
    return resolutionFiles(this.db, linkKinds, paths);
  }
  /** Path, module and status of every stored file, without decoding records. */
  fileSummaries(): ReturnType<typeof fileSummaries> {
    return fileSummaries(this.db);
  }
  getFile(path: string): GraphFile | undefined {
    return readFile(this.db, path);
  }
  contexts(): ContextFile[] {
    const bodies = this.db
      .prepare("SELECT body FROM graph_contexts ORDER BY path")
      .all()
      .map((row) => row.body as string);
    const retained = new Set(bodies);
    for (const body of this.decodedContexts.keys())
      if (!retained.has(body)) this.decodedContexts.delete(body);
    return bodies
      .map((body) => {
        let file = this.decodedContexts.get(body);
        if (!file) {
          file = JSON.parse(body) as ContextFile;
          this.decodedContexts.set(body, file);
        }
        return structuredClone(file);
      })
      .sort((a, b) => compare(a.path, b.path));
  }
  replaceContexts(files: readonly ContextFile[]): void {
    const previous = new Map(
      this.contexts().map((file) => [file.path, JSON.stringify(file)]),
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
    this.transaction(() => {
      const remove = this.db.prepare("DELETE FROM graph_contexts WHERE path=?");
      const insert = this.db.prepare(
        "INSERT INTO graph_contexts VALUES (?,?) ON CONFLICT(path) DO UPDATE SET body=excluded.body",
      );
      for (const path of removed) remove.run(path);
      for (const [path, body] of changed) insert.run(path, body);
    });
  }
  isParseFailure(path: string): boolean {
    return isParseFailure(this.db, path);
  }
  failedFiles(): FailedFile[] {
    return failedFiles(this.db);
  }
  /**
   * C-55: the paths this connection has passed to `replaceFile`, in order.
   * Every file-level fact (record, symbols, resolver projection) is written
   * only by `replaceFile` and `removeFile`, so a reader that kept decoded
   * facts knows what to read again. Removals are not listed: a reader keeps
   * facts only for paths the store lists now, and a removed path that comes
   * back is written by `replaceFile`. A write rolled back later is still
   * listed: the list may name a path that need not be re-read, never miss
   * one that must.
   */
  private readonly pathWrites: string[] = [];
  /** A point in this connection's path writes (`pathsWrittenSince`). */
  writeMark(): number {
    return this.pathWrites.length;
  }
  /** The paths written by `replaceFile` after `mark`. */
  pathsWrittenSince(mark: number): Set<string> {
    return new Set(this.pathWrites.slice(mark));
  }
  /** Each path's symbols, as `findSymbols({ file })` returns them. */
  symbolsOfFiles(paths: readonly string[]): Map<string, GraphSymbol[]> {
    return symbolsOfFiles(this.db, paths);
  }
  replaceFile(file: GraphFile, parseFailure = false): void {
    this.pathWrites.push(file.path);
    let facts: ReturnType<typeof fileFacts>;
    try {
      validateFile(file);
      facts = fileFacts(this.projectId, file);
    } catch (error) {
      this.failedWrite();
      throw error;
    }
    const sql = this.writer();
    count("store.filesWritten");
    count("store.symbolRowsWritten", facts.symbols.length);
    this.transaction(() => {
      writeFileRows(file, facts, parseFailure, sql, (link) =>
        this.insertLink(link, sql),
      );
    });
  }
  private insertLink(link: GraphLink, sql: Sql): void {
    insertLinkRows(link, sql);
  }
  removeFile(path: string): void {
    count("store.filesRemoved");
    const remove = () =>
      this.db.prepare("DELETE FROM graph_files WHERE path=?").run(path);
    // A write of an index run carries or checks its mark.
    if (this.indexRun.state !== "idle") this.transaction(remove);
    else {
      this.beforeWrite();
      const entered = this.enterTurnstile();
      try {
        remove();
      } finally {
        if (entered) this.leaveTurnstile();
      }
    }
  }
  findSymbols(query: SymbolQuery = {}): GraphSymbol[] {
    return findSymbols(this.db, query);
  }
  symbolReferences(ids: ReadonlySet<string>): SymbolReference[] {
    return symbolReferences(this.db, ids);
  }
  private selectLinks(
    where = "",
    values: string[] = [],
    limit?: number,
  ): GraphLink[] {
    // The capability check and the read describe one database state.
    return this.snapshot(() =>
      selectLinkRows(
        this.db,
        this.fileStatusIndex,
        this.libraryTable(),
        where,
        values,
        limit,
      ),
    );
  }
  links(): GraphLink[] {
    return this.selectLinks();
  }
  /** One module's parsed links, as links() reports them. */
  moduleLinks(module: string): GraphLink[] {
    return this.selectLinks("l.module=? AND l.origin='parse'", [module]);
  }
  outgoing(id: string, kind?: string): GraphLink[] {
    return this.selectLinks(
      `l.source=?${kind === undefined ? "" : " AND l.kind=?"}`,
      kind === undefined ? [id] : [id, kind],
    );
  }
  incoming(id: string, kind?: string): GraphLink[] {
    const filter = kind === undefined ? "" : " AND kind=?";
    return this.selectLinks(
      `l.id IN (SELECT id FROM graph_links WHERE target=?${filter} UNION SELECT link FROM graph_candidates WHERE symbol=?${filter})`,
      kind === undefined ? [id, id] : [id, kind, id, kind],
    );
  }
  unresolved(): GraphLink[] {
    return this.selectLinks("l.resolution='unresolved'");
  }
  ambiguous(): GraphLink[] {
    return this.selectLinks("l.resolution='ambiguous'");
  }
  /**
   * Project links whose target, or one of whose candidates, is library unit
   * `unit` (any ecosystem), or exactly symbol `symbol` in it.
   */
  libraryUses(unit: string, symbol: string | undefined, limit: number) {
    queryLimit(limit);
    return this.snapshot(() =>
      !this.libraryTable()
        ? []
        : this.selectLinks(
            `l.id IN (SELECT link FROM graph_library_targets WHERE unit=?${symbol === undefined ? "" : " AND symbol=?"})`,
            symbol === undefined ? [unit] : [unit, symbol],
            limit,
          ),
    );
  }
  /** Whether any link targets library unit `unit` of this ecosystem. */
  hasLibraryUnit(unit: string, ecosystem: string): boolean {
    return this.snapshot(
      () =>
        this.libraryTable() &&
        !!this.db
          .prepare(
            "SELECT 1 FROM graph_library_targets WHERE unit=? AND ecosystem=? LIMIT 1",
          )
          .get(unit, ecosystem),
    );
  }
  /** Exact counts of the same links as libraryUses, by class. */
  libraryUseCounts(
    unit: string,
    symbol: string | undefined,
  ): { library: number; candidateSet: number } {
    return this.snapshot(() =>
      !this.libraryTable()
        ? { library: 0, candidateSet: 0 }
        : libraryUseCounts(this.db, unit, symbol),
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
  private inSteps(writes: (write: (step: () => void) => void) => void): void {
    this.beforeWrite();
    if (this.batching && this.writeAheadLog && this.openTurnstile())
      writes((step) => this.transaction(step));
    else this.transaction(() => writes((step) => step()));
  }
  resolveLinks(resolutions: readonly LinkResolution[]): void {
    const current = this.links();
    const decider = new LinkDecider(this.findSymbols(), (path) =>
      cleanContext(this.db, path),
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
      const sql = this.writer();
      this.inSteps((write) => writeTargets(current, desired, sql, write));
    }
  }
  replaceAnalysis(
    module: string,
    result: ResolutionResult,
    validated?: ValidatedAnalysis,
  ): void {
    if (validated)
      return this.writeAnalysis(validated.current, validated.desired);
    const current = this.analysisLinks(module);
    const desired = resolutionFacts(
      this.projectId,
      module,
      result,
      (path) => readFile(this.db, path),
      this.findSymbols(),
      current,
      (path) => cleanContext(this.db, path),
    );
    this.writeAnalysis(current, desired);
  }
  /** Every link of one module, parsed and added, as links() reports them. */
  analysisLinks(module: string): GraphLink[] {
    return this.selectLinks("l.module=?", [module]);
  }
  analysisLinksAt(module: string, paths: ReadonlySet<string>): GraphLink[] {
    return this.selectLinks(linksAt, [JSON.stringify([...paths]), module]);
  }
  /**
   * One module's parsed links as a resolver receives them: unresolved, with
   * no target, candidates or library targets, so none of those rows is read.
   * Each is the record moduleLinks() returns, with those fields cleared.
   */
  moduleInputLinks(module: string): GraphLink[] {
    return selectModuleInputLinks(this.db, this.fileStatusIndex, "l.module=?", [
      module,
    ]);
  }
  moduleInputLinksAt(module: string, paths: ReadonlySet<string>): GraphLink[] {
    return selectModuleInputLinks(this.db, this.fileStatusIndex, linksAt, [
      JSON.stringify([...paths]),
      module,
    ]);
  }
  /** Writes only the rows of `desired` that differ from `current`. */
  private writeAnalysis(
    current: readonly GraphLink[],
    desired: readonly GraphLink[],
  ): void {
    count("store.linksCompared", current.length);
    if (sameLinks(current, desired)) return;
    const sql = this.writer();
    this.inSteps((write) => {
      writeAnalysisRows(current, desired, sql, write, (link) =>
        this.insertLink(link, sql),
      );
    });
  }
  neighbourhood(id: string, depth: number, kind?: string): Neighbourhood {
    return neighbourhood(
      this.db,
      (linkId) => this.selectLinks("l.id=?", [linkId])[0]!,
      id,
      depth,
      kind,
    );
  }
  /** Command preflight reads metadata without returning source text or parse facts. */
  fileInventory(path?: string): ReturnType<typeof fileInventory> {
    return fileInventory(this.db, path);
  }
  contextInventory(): ReturnType<typeof contextInventory> {
    return contextInventory(this.db);
  }
  counts() {
    const count = (table: string, where = "") =>
      Number(
        this.db.prepare(`SELECT count(*) AS n FROM ${table} ${where}`).get()!.n,
      );
    // Every class from one database state.
    return this.snapshot(() => ({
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
  toolchainLinkCounts(module: string): {
    upgradedSeen: number;
    upgradedNoneSeen: number;
    confirmed: number;
  } {
    const out = { upgradedSeen: 0, upgradedNoneSeen: 0, confirmed: 0 };
    for (const link of this.moduleLinks(module)) {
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
  getSymbol(id: string): GraphSymbol | undefined {
    return getSymbol(this.db, id);
  }
  searchSymbols(
    text: string,
    limit: number,
    caseSensitive = false,
  ): GraphSymbol[] {
    return searchSymbols(this.db, text, limit, caseSensitive);
  }
  fileSnapshot(path: string): { text: string; hash: string } | undefined {
    return fileSnapshot(this.db, path);
  }
  symbolsAt(
    file: string,
    start: number,
    end: number,
    point: boolean,
  ): GraphSymbol[] {
    return symbolsAt(this.db, file, start, end, point);
  }
  hasFile(path: string): boolean {
    return !!this.db
      .prepare("SELECT path FROM graph_files WHERE path=?")
      .get(path);
  }
  namedSymbols(name: string, limit: number): GraphSymbol[] {
    return namedSymbols(this.db, name, limit);
  }
  symbolsForFile(path: string, limit: number): GraphSymbol[] {
    return symbolsForFile(this.db, path, limit);
  }
  linksForFile(path: string, limit?: number): GraphLink[] {
    if (limit !== undefined) queryLimit(limit);
    return this.selectLinks("l.file=?", [path], limit);
  }
  callLinks(
    id: string,
    direction: "incoming" | "outgoing",
    limit: number,
  ): GraphLink[] {
    queryLimit(limit);
    return direction === "outgoing"
      ? this.selectLinks("l.source=? AND l.kind='calls'", [id], limit)
      : this.selectLinks(
          "l.id IN (SELECT id FROM graph_links WHERE target=? AND kind='calls' UNION SELECT link FROM graph_candidates WHERE symbol=? AND kind='calls')",
          [id, id],
          limit,
        );
  }
  /** Exact counts of a symbol's incoming calls by class, the same rows as
   * callLinks(id, "incoming"): definite (a target) and candidate set (no
   * target, with candidates). Counting only; no link bodies are decoded. */
  incomingCallCounts(id: string): { definite: number; candidateSet: number } {
    return incomingCallCounts(this.db, id);
  }
  /** Stream only unresolved call rows with a relevant spelling or explicit target hint.
   * SQL is a broad prefilter; the caller must classify the stored evidence. */
  *unresolvedCallHints(target: GraphSymbol): Generator<GraphLink> {
    for (const id of unresolvedCallHintIds(this.db, target))
      yield this.selectLinks("l.id=?", [id])[0]!;
  }
}
