// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  closeWriteAheadLog,
  isDatabaseFile,
  openDatabase,
  openWriteAheadLog,
} from "../storage/local.js";
import { accessSync, constants } from "node:fs";
import { totalmem } from "node:os";
import { GraphIndexTakenOver } from "./store-errors.js";
import {
  advanceSequence,
  checkClaimedCapture,
  indexGeneration,
  indexRunMark,
  releaseClaim,
  verifyCapture,
  type IndexRun,
} from "./store-run-state.js";
import {
  countStatements,
  createGraphSchema,
  fileStatusIndex,
  graphSchema,
  schemaCurrent,
} from "./store-schema.js";
import { count } from "./work.js";

/**
 * The graph store's SQLite connection: its open and schema, the journal and
 * turnstile its writes go through, and the write transactions, batches and
 * index-run ownership checks every graph write commits with.
 */
export class GraphStoreConnection {
  protected readonly db: DatabaseSync;
  readonly projectId: string;
  /** " INDEXED BY graph_file_status" when that covering index exists, else ""
   * (see `fileStatusIndex`). */
  protected fileStatusIndex = "";
  /** This writable connection uses a write-ahead log (see openWriteAheadLog). */
  protected writeAheadLog = false;
  /** A writable connection's file, until its first graph write chooses the journal. */
  private path: string | undefined;
  /** A SQLite version a test supplies instead of the engine's own. */
  private readonly sqliteVersion: string | undefined;
  /**
   * Before the first graph write: commits without a sync on a local disk
   * (C-6). Trust comes only from the completion record: every write after it
   * deletes it (the triggers made at open) and it is written last, with a full sync.
   * A store cut short is some prefix of its commits, so it is either the
   * previous completed state or reports incomplete; the next run repairs it.
   * Chosen at the first write, not at open: a query that writes nothing
   * leaves the file's bytes and journal mode as they were.
   */
  protected beforeWrite(): void {
    if (this.path === undefined || this.db.isTransaction) return;
    this.writeAheadLog =
      this.sqliteVersion === undefined
        ? openWriteAheadLog(this.db, this.path)
        : openWriteAheadLog(this.db, this.path, this.sqliteVersion);
    this.path = undefined;
  }
  /**
   * Known to have library targets (schema 4). A graph never returns to
   * schema 3, so once true it stays true; a writable store migrates on open.
   */
  protected libraryKnown = false;
  constructor(
    path: string,
    projectId?: string,
    options: { readOnly?: boolean; sqliteVersion?: string } = {},
  ) {
    this.sqliteVersion = options.sqliteVersion;
    this.db = countStatements(
      openDatabase(path, { readOnly: options.readOnly ?? false }),
      (rows, meta) => {
        this.rowsWritten += rows;
        if (!meta) this.graphRowsWritten += rows;
      },
    );
    try {
      if (options.readOnly) {
        const schema = graphSchema(this.db);
        // Schema 3 (0.1.0) has no library targets; it reads as having none.
        if (schema !== "3" && schema !== "4")
          throw Error("Unsupported graph schema; rebuild the index");
        const saved = this.db
          .prepare("SELECT value FROM graph_meta WHERE key='project'")
          .get()?.value;
        if (
          typeof saved !== "string" ||
          (projectId !== undefined && saved !== projectId)
        )
          throw Error(
            "Graph belongs to a different project or has no identity",
          );
        this.projectId = saved;
        this.fileStatusIndex = fileStatusIndex(this.db);
        this.libraryKnown = schema === "4";
        return;
      }
      this.path = path;
      // Connection-local and allocated as pages are touched. Use at most
      // 1/64 of available system/container memory, with a 64 MiB ceiling.
      // Keep explicit SQLite defaults and the standard cache on readers.
      const memory = Math.min(
        totalmem(),
        process.constrainedMemory() || Infinity,
      );
      const cacheKiB = Math.min(64 * 1024, Math.floor(memory / (64 * 1024)));
      if (
        cacheKiB > 2000 &&
        this.db.prepare("PRAGMA cache_size").get()?.cache_size === -2000
      )
        this.db.exec(`PRAGMA cache_size=-${cacheKiB}`);
      this.db.exec("PRAGMA foreign_keys=ON");
      // No turnstile for a database in memory or named by a URI: only one
      // connection writes it, and the name is no path beside it.
      if (isDatabaseFile(path)) this.turnstileFile = `${path}-turnstile`;
      // C-37: an open that finds its schema and identity in place writes
      // nothing, so a query opened writable takes no write lock. Otherwise
      // the schema work is written before this connection has fixed its
      // journal, so it takes no turnstile, as before C-37.
      const inPlace =
        schemaCurrent(this.db) &&
        !!this.db.prepare("SELECT 1 FROM graph_meta WHERE key='project'").get();
      const entered = !inPlace && this.enterTurnstile();
      try {
        if (!inPlace)
          createGraphSchema(
            this.db,
            (action) => this.transaction(action),
            projectId,
          );
        this.fileStatusIndex = fileStatusIndex(this.db);
        this.libraryKnown = true;
      } finally {
        if (entered) this.leaveTurnstile();
      }
      this.projectId = this.db
        .prepare("SELECT value FROM graph_meta WHERE key='project'")
        .get()!.value as string;
      if (projectId !== undefined && projectId !== this.projectId)
        throw Error("Graph belongs to a different project");
    } catch (error) {
      this.turnstile?.close();
      this.db.close();
      throw error;
    }
  }
  /**
   * C-37: the turnstile, a lock-only database beside the store. Every write
   * of this store takes it before it asks for the write lock and leaves it
   * once it has the lock, and a batch is begun the same way. A writer waiting
   * for the write lock therefore holds the turnstile, so the batching run
   * cannot begin its next batch: the waiter gets the write lock when the
   * current batch commits. SQLite's own file lock is the turnstile, so it
   * works across processes and is released when its holder dies. Undefined
   * until first needed; null where it cannot be opened, and then no batch
   * forms (each write commits on its own).
   */
  private turnstile: DatabaseSync | null | undefined;
  private turnstileFile: string | undefined;
  private turnstileDepth = 0;
  protected openTurnstile(): DatabaseSync | null {
    if (this.turnstileFile === undefined) return null;
    if (this.turnstile === undefined)
      try {
        this.turnstile = openDatabase(this.turnstileFile);
        // SQLite opens a file it cannot write read-only, and a lock taken
        // through it does not exclude another writer: no turnstile then.
        accessSync(this.turnstileFile, constants.W_OK);
      } catch {
        this.turnstile?.close();
        this.turnstile = null;
      }
    return this.turnstile;
  }
  protected enterTurnstile(): boolean {
    // Only a connection that writes through the write-ahead log can batch,
    // so only it takes turns: with a rollback journal every write commits
    // alone, as before C-37, and taking the turnstile would only add a lock
    // to each write. A connection fixes its journal at its first write
    // (beforeWrite) and keeps that decision for its life, so it never holds
    // the turnstile under one journal and asks for it under another. The
    // constructor's schema work comes before that and takes no turn. One
    // gap is accepted: a connection that kept the rollback journal because
    // another connection blocked its switch takes no turn even if a later
    // connection moves the file to the write-ahead log; its writes are then
    // correct but wait without the one-batch bound.
    if (!this.writeAheadLog || !this.openTurnstile()) return false;
    if (this.turnstileDepth === 0) this.turnstile!.exec("BEGIN IMMEDIATE");
    this.turnstileDepth++;
    return true;
  }
  protected leaveTurnstile(): void {
    if (--this.turnstileDepth === 0) this.turnstile!.exec("ROLLBACK");
  }
  /**
   * Statements for one write operation, each prepared once and reused for
   * every row (C-2). A statement prepared per row holds native memory, with
   * this schema's triggers compiled in, that V8 does not see, so it is not
   * freed promptly: hundreds of thousands per module write grew RSS by
   * gigabytes.
   */
  protected writer(): (sql: string) => StatementSync {
    const statements = new Map<string, StatementSync>();
    return (sql) => {
      let statement = statements.get(sql);
      if (!statement) statements.set(sql, (statement = this.db.prepare(sql)));
      return statement;
    };
  }
  /** This connection's index run (C-22; see `IndexRun`). */
  protected indexRun: IndexRun = { state: "idle" };
  /**
   * C-37: rows a batched write may add before it commits, counted as the
   * direct changes each write statement reports (the rows it inserts,
   * updates or deletes itself). Rows that triggers and cascades change are
   * not counted, so a batch holds more rows than its budget: on restic a
   * resolution batch cut at 50,000 direct changes held about 93,000 rows
   * as SQLite's total_changes() counts them. A cold cli/cli index on disk
   * took 224.5 s committing each file and 128.7 s in batches of 50,000
   * (with checkpoints every 100,000 pages); 20,000 was measured slower.
   * Tests lower it to put batch boundaries inside small fixtures.
   */
  static writeBatchRows = 50_000;
  /** Inside writeBatch: writes share one transaction until the budget is met. */
  protected batching = false;
  /** The count of rows written (rowsWritten) when the open batch began. */
  private batchOpen: number | undefined;
  /**
   * C-37: runs `action` with its graph writes grouped into transactions of
   * about writeBatchRows rows (each one write, so a batch can end up to one
   * write over). A batch is one commit: the run's ownership checks, mark and
   * data-version bookkeeping happen at its BEGIN and COMMIT, as for any
   * other commit. Each batch begins through the turnstile, so a writer that
   * is waiting stops the next batch from beginning: it waits for at most the
   * batch in progress. A write
   * that fails undoes the open batch with it: the store is then the state
   * after the run's earlier commits, as after a crash, and the run's mark
   * (from its first commit) makes the next run redo the work. Savepoints
   * per write would keep the others, but made each link insert inside them
   * several times slower (C-37 measurements). A batch only forms
   * under the write-ahead log, where readers are never blocked, and with a
   * turnstile; otherwise each write commits on its own as before (C-6). The
   * open batch commits when `action` ends, also when it throws; then an
   * error of that commit does not replace the action's own.
   */
  async writeBatch<T>(action: () => Promise<T>): Promise<T> {
    if (this.batching) return await action();
    this.batching = true;
    let result: T;
    try {
      result = await action();
    } catch (error) {
      this.endBatch(true);
      throw error;
    }
    this.endBatch(false);
    return result;
  }
  /**
   * Ends `writeBatch`, committing the open batch. A commit error is thrown
   * only when the action succeeded, so it never replaces the action's own.
   */
  private endBatch(actionFailed: boolean): void {
    this.batching = false;
    if (this.batchOpen === undefined) return;
    try {
      this.commitTransaction();
    } catch (error) {
      if (!actionFailed) throw error;
    }
  }
  /**
   * Rows written by this connection's statements, as SQLite reports each
   * statement's direct changes (rows changed by triggers and cascades are
   * not among them), summed
   * as the statements run, so counting a batch takes no SQL of its own.
   */
  private rowsWritten = 0;
  /**
   * C-62: the rows of graph tables other than graph_meta written by this
   * connection, and their count when the open transaction began: a claim's
   * undo snapshot is kept until a transaction that wrote graph rows commits.
   */
  private graphRowsWritten = 0;
  private transactionGraphRows = 0;
  private totalChanges(): number {
    return this.rowsWritten;
  }
  /**
   * Undoes the open write transaction. SQLite may already have rolled it
   * back itself (a full disk, an I/O error); then there is nothing to undo,
   * and the error that caused it is the one the caller reports.
   */
  private rollback(): void {
    this.batchOpen = undefined;
    if (this.db.isTransaction)
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // The original error is reported.
      }
    // C-62: a claim whose first rows never committed is released.
    releaseClaim(this.db, this.indexRun);
  }
  /** A write that fails before it reaches SQL undoes the open batch too. */
  protected failedWrite(): void {
    if (this.batchOpen !== undefined) this.rollback();
  }
  protected transaction(action: () => void): void {
    if (this.batchOpen !== undefined) return this.batchedWrite(action);
    this.beforeWrite();
    const entered = this.enterTurnstile();
    // C-35: the invalidation triggers write, so each graph write statement in
    // a transaction keeps a statement journal. SQLite keeps it in a temporary
    // file once it outgrows a small buffer, which cost hundreds of
    // microseconds per row: a cold restic index spent 50 of 64 s in SQL in
    // memory-backed storage, 12 s with these journals in memory. SQLite
    // chooses where they go when the write transaction begins, so temporary
    // storage is in memory only for the BEGIN. Sorts, which would otherwise
    // be held in memory whole, keep their temporary files. A statement
    // journal only undoes one statement and is never used to recover from a
    // crash; it holds at most the pages one statement changes.
    try {
      this.db.exec("PRAGMA temp_store=MEMORY");
      try {
        this.db.exec("BEGIN IMMEDIATE");
      } catch (error) {
        this.db.exec("PRAGMA temp_store=DEFAULT");
        throw error;
      }
    } finally {
      if (entered) this.leaveTurnstile();
    }
    try {
      this.db.exec("PRAGMA temp_store=DEFAULT");
      const run = this.indexRun;
      // Every commit of an index run first proves, under the write lock,
      // that no other run has written since it began: its first commit that
      // no other connection has committed at all since it began reading;
      // each later one that the mark is still its own. Otherwise it writes
      // nothing more.
      if (run.state === "pending") {
        if (
          this.commandDataVersion() !== run.version ||
          (!run.takeOver && indexRunMark(this.db) !== undefined)
        )
          throw new GraphIndexTakenOver();
        // C-62 (Sol review): the claim commits on its own, before the
        // capture check: a verified no-edit run that reads after it finds no
        // completion and indexes; one that read before it read the disk
        // before this run's check, which then sees any change since its
        // capture. What the check protects (R5) is read here, in the
        // claim's own transaction: a published completion, which the claim
        // removes. A crashed claimer's state is never protection: its claim
        // already removed the completion.
        const protectedCompletion =
          this.db
            .prepare("SELECT 1 FROM graph_meta WHERE key='command-complete'")
            .get() !== undefined;
        this.db
          .prepare(
            "INSERT INTO graph_meta VALUES ('index-run',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          )
          .run(run.id);
        // C-62: the claim starts a new generation; only the run holding the
        // newest one publishes (finishIndexRun, completeGraphCommandState).
        this.db
          .prepare(
            "INSERT INTO graph_meta VALUES ('index-generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1",
          )
          .run();
        run.generation = indexGeneration(this.db);
        advanceSequence(this.db);
        run.claimSequence = Number(
          this.db
            .prepare("SELECT value FROM graph_meta WHERE key='index-sequence'")
            .get()!.value,
        );
        // Only what must go now, for safety: the command completion (so no
        // verified reader takes the shortcut). `analysis-complete` stays
        // true until the run writes a graph row: the first one deletes it,
        // in that same transaction, through the invalidation trigger (and
        // explicitly below). A refused claim never touches it, so the next
        // index is incremental (manager's ruling after the measured cost).
        this.db
          .prepare(
            "DELETE FROM graph_meta WHERE key IN ('command-complete','completion-sequence')",
          )
          .run();
        const claimVersion = this.commandDataVersion();
        this.db.exec("COMMIT");
        count("index.claimCommits");
        run.state = "written";
        run.version = claimVersion;
        run.claimed = { protected: protectedCompletion };
        this.claimCommitted();
        // The transaction for the run's first rows, begun as any is,
        // through the turnstile (Opus review).
        const queued = this.enterTurnstile();
        this.db.exec("PRAGMA temp_store=MEMORY");
        try {
          this.db.exec("BEGIN IMMEDIATE");
        } finally {
          this.db.exec("PRAGMA temp_store=DEFAULT");
          if (queued) this.leaveTurnstile();
        }
        // Another connection may have committed between the two.
        if (indexRunMark(this.db) !== run.id) throw new GraphIndexTakenOver();
        checkClaimedCapture(this.indexRun);
        if (this.commandDataVersion() !== run.version) run.interleaved = true;
      } else if (run.state === "written") {
        if (indexRunMark(this.db) !== run.id) throw new GraphIndexTakenOver();
        if (run.claimed) checkClaimedCapture(this.indexRun);
        else verifyCapture(this.indexRun);
        // A writer that is not an index run: this run's result is no longer
        // its own, so it publishes no completion.
        if (this.commandDataVersion() !== run.version) run.interleaved = true;
      }
    } catch (error) {
      this.rollback();
      throw error;
    }
    this.transactionGraphRows = this.graphRowsWritten;
    if (this.batching && this.writeAheadLog && this.turnstile) {
      this.batchOpen = this.totalChanges();
      return this.batchedWrite(action);
    }
    try {
      action();
    } catch (error) {
      this.rollback();
      throw error;
    }
    this.commitTransaction();
  }
  /** One write inside the open batch, then its commit once the budget is met. */
  private batchedWrite(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.rollback();
      throw error;
    }
    if (
      this.totalChanges() - this.batchOpen! >=
      (this.constructor as typeof GraphStoreConnection).writeBatchRows
    )
      this.commitTransaction();
  }
  /** Commits the open write transaction and records it for the run. */
  private commitTransaction(): void {
    this.batchOpen = undefined;
    count("store.writeCommits");
    const run = this.indexRun;
    try {
      // Read under the write lock, before the commit: this connection's own
      // commit does not change it, another connection's later one does.
      // C-62: the first transaction that wrote graph rows ends the claim's
      // release on failure; an empty or meta-only one does not.
      const rows =
        run.state !== "idle" &&
        run.claimed !== undefined &&
        this.graphRowsWritten > this.transactionGraphRows;
      // The run's first graph rows: the stored analysis is no longer the
      // last finished run's (the trigger has removed the record already).
      if (rows)
        this.db
          .prepare("DELETE FROM graph_meta WHERE key='analysis-complete'")
          .run();
      const version =
        run.state === "idle" ? undefined : this.commandDataVersion();
      this.db.exec("COMMIT");
      if (run.state !== "idle") {
        run.state = "written";
        run.version = version!;
        if (rows) run.claimed = undefined;
      }
    } catch (error) {
      this.rollback();
      throw error;
    }
  }
  /**
   * C-62: called once a run's claim has committed, before the transaction
   * that holds its capture check and first rows begins. Nothing here;
   * tests stop a run at this point.
   */
  protected claimCommitted(): void {}
  commandDataVersion(): number {
    return Number(this.db.prepare("PRAGMA data_version").get()!.data_version);
  }
  close(): void {
    try {
      // A writable connection that wrote nothing but found a log left by a
      // killed run still leaves the store at rest (C-6): a healthy store is
      // not touched.
      if (
        !this.writeAheadLog &&
        this.path !== undefined &&
        this.db.isOpen &&
        this.db.prepare("PRAGMA journal_mode").get()?.journal_mode === "wal"
      )
        this.beforeWrite();
      // The last connection checkpoints the log into the database (synced)
      // and the store is left with a rollback journal, as at rest before C-6.
      if (this.writeAheadLog && this.db.isOpen) closeWriteAheadLog(this.db);
    } finally {
      this.turnstile?.close();
      this.db.close();
    }
  }
}
