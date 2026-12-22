// SPDX-License-Identifier: MIT
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  closeWriteAheadLog,
  isDatabaseFile,
  openDatabase,
  openWriteAheadLog,
  writeAheadLogSafe,
} from "../storage/local.js";
import { dirname } from "node:path";
import { accessSync, constants, statSync } from "node:fs";
import { beginImmediate } from "../storage/write-lock.js";
import { totalmem } from "node:os";
import { GraphIndexTakenOver, graphDamageError } from "./store-errors.js";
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
  dropDeferred,
  fileStatusIndex,
  forgetStatements,
  readGraphProject,
  restoreEndIndexes,
  restoreLinkIndexes,
  restoreTriggers,
  schemaCurrent,
} from "./store-schema.js";
import { storeHooks, storeSettings } from "./store-hooks.js";
import type { ContextFile } from "./types.js";
import { count } from "./work.js";

/**
 * The SQLite graph store's state: its connection and schema facts, the
 * journal and turnstile its writes go through, the open write batch, its
 * index run and what its last finished run recorded. The functions of
 * store-connection.ts (open, transactions, batches and index-run ownership
 * checks), store-runs.ts (the index-run lifecycle) and store.ts (the
 * graph's reads and writes) take it as their first parameter.
 */
export interface SqliteGraphStore {
  readonly db: DatabaseSync;
  projectId: string;
  /** files, getFile, filesAt, findSymbols, links and moduleLinks decode fresh records every call. */
  readonly independentReads: true;
  /** " INDEXED BY graph_file_status" when that covering index exists, else ""
   * (see `fileStatusIndex`). */
  fileStatusIndex: string;
  /** This writable connection uses a write-ahead log (see openWriteAheadLog). */
  writeAheadLog: boolean;
  /**
   * A writable connection's file, until a graph write chooses the journal:
   * the first one, or a later one when another connection refused the
   * write-ahead log (see `beforeWrite`).
   */
  path: string | undefined;
  /**
   * The database file this connection opened (`fileStatKey`), by stat before
   * and after the open (no descriptor of its own, which on POSIX would drop
   * the process's locks on close). Undefined for a database in memory or
   * named by a URI, or a file replaced or changed during the open.
   */
  readonly fileKey: string | undefined;
  /** A SQLite version a test supplies instead of the engine's own. */
  readonly sqliteVersion: string | undefined;
  /**
   * Known to have library targets (schema 4). A graph never returns to
   * schema 3, so once true it stays true; a writable store migrates on open.
   */
  libraryKnown: boolean;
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
  turnstile: DatabaseSync | null | undefined;
  turnstileFile: string | undefined;
  turnstileDepth: number;
  /** This connection's index run (C-22; see `IndexRun`). */
  indexRun: IndexRun;
  /** Inside writeBatch: writes share one transaction until the budget is met. */
  batching: boolean;
  /** The count of rows written (rowsWritten) when the open batch began. */
  batchOpen: number | undefined;
  /**
   * Rows written by this connection's statements, as SQLite reports each
   * statement's direct changes (rows changed by triggers and cascades are
   * not among them), summed
   * as the statements run, so counting a batch takes no SQL of its own.
   */
  rowsWritten: number;
  /**
   * C-62: the rows of graph tables other than graph_meta written by this
   * connection, and their count when the open transaction began: a claim's
   * undo snapshot is kept until a transaction that wrote graph rows commits.
   */
  graphRowsWritten: number;
  transactionGraphRows: number;
  /**
   * The data version at which this connection's last finished run was
   * current. A completion record is written only while it still is (C-22).
   */
  finishedVersion: number | undefined;
  /**
   * C-62: the run generation this connection's last finished run held. A
   * newer run has claimed the store when it differs: then this connection
   * publishes nothing, not even the interleaved mark, which would replace
   * the newer run's own.
   */
  finishedGeneration: number | undefined;
  /**
   * C-62 (Opus review): whether this connection's last finished run wrote
   * anything. One that wrote nothing, overtaken by another run's completion
   * published after its baseline, leaves that completion as it is.
   */
  finishedWrote: boolean;
  /** C-62: that run's capture no longer matched the disk: it publishes nothing. */
  finishedStale: boolean;
  /** C-62 (R3): whether that run claimed the store (its claim removed the completion it saw). */
  finishedClaimed: boolean;
  /** C-62 (R3): the sequence value of the completion that run's baseline saw (null: none, or one without a value). */
  finishedObserved: string | null | undefined;
  /** C-62: the `index-sequence` value that run's claim set, if it claimed. */
  finishedClaimSequence: number | undefined;
  /**
   * The sequence value of the completion this connection's last
   * `completeGraphCommandState` published or found standing, read with it.
   */
  publishedSequence: string | undefined;
  /** Decoded context records by stored body (see `contexts`). */
  readonly decodedContexts: Map<string, ContextFile>;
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
  readonly pathWrites: string[];
  /**
   * C-48 review: called by each of the store's reads while a query runs
   * (see `withReadCheckpoint`), so a cancel is acted on at the next read.
   */
  readCheckpoint: (() => void) | undefined;
  /** The writes' statements, each prepared once per connection (`writer`). */
  statements: Map<string, StatementSync>;
  /** Write transactions that began without the write-ahead log it wanted. */
  writesWithoutLog: number;
}

/**
 * Before the first graph write: commits without a sync on a local disk
 * (C-6). Trust comes only from the completion record: every write after it
 * deletes it (the triggers made at open) and it is written last, with a full sync.
 * A store cut short is some prefix of its commits, so it is either the
 * previous completed state or reports incomplete; the next run repairs it.
 * Chosen at the first write, not at open: a query that writes nothing
 * leaves the file's bytes and journal mode as they were.
 */
export function beforeWrite(store: SqliteGraphStore): void {
  if (store.path === undefined || store.db.isTransaction) return;
  const version = store.sqliteVersion;
  // Changing the journal changes this connection's data version, which a
  // run compares with its own to find other connections' commits.
  const run = store.indexRun;
  const before =
    run.state === "idle" ? undefined : storeHooks.commandDataVersion(store);
  store.writeAheadLog =
    version === undefined
      ? openWriteAheadLog(store.db, store.path)
      : openWriteAheadLog(store.db, store.path, version);
  if (store.writeAheadLog) {
    store.path = undefined;
    // A run's own switch is not another connection's write: when nothing
    // else has committed since the run's last check, it is the new baseline.
    if (run.state !== "idle" && before === run.version)
      run.version = storeHooks.commandDataVersion(store);
    return;
  }
  // The switch into the log never waits (openWriteAheadLog): another
  // connection inside a read refuses it, and the write goes on with the
  // rollback journal, committing on its own with a full sync (no C-37
  // batch). Every later write transaction tries again, so a run whose
  // first write met a reader is not left so for all of its writes.
  count("store.writesWithoutLog");
  store.writesWithoutLog++;
  if (
    !isDatabaseFile(store.path) ||
    !writeAheadLogSafe(
      dirname(store.path),
      version ??
        String(
          store.db.prepare("SELECT sqlite_version() AS version").get()!.version,
        ),
    )
  )
    store.path = undefined;
}

/**
 * A database file's state by stat alone: which file (device, inode, path)
 * and its change markers (size, modification and change times in
 * nanoseconds), so a file copied over another in place differs. Undefined
 * when there is no such file, or for a database in memory or named by a URI.
 */
export function fileStatKey(path: string): string | undefined {
  if (!isDatabaseFile(path)) return undefined;
  const file = statSync(path, { bigint: true, throwIfNoEntry: false });
  return (
    file &&
    `${file.dev}:${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}\u0000${path}`
  );
}

/**
 * A writer's page cache, connection-local and allocated as pages are touched:
 * at most 1/64 of available system/container memory, with a 64 MiB ceiling.
 * Explicit SQLite defaults and the standard cache on readers are kept.
 */
export function growPageCache(db: DatabaseSync): void {
  const memory = Math.min(totalmem(), process.constrainedMemory() || Infinity);
  const cacheKiB = Math.min(64 * 1024, Math.floor(memory / (64 * 1024)));
  if (
    cacheKiB > 2000 &&
    db.prepare("PRAGMA cache_size").get()?.cache_size === -2000
  )
    db.exec(`PRAGMA cache_size=-${cacheKiB}`);
}

/** Opens the graph store at `path` (see `SqliteGraphStore`). */
export function openSqliteGraphStore(
  path: string,
  projectId?: string,
  options: { readOnly?: boolean; sqliteVersion?: string } = {},
): SqliteGraphStore {
  const before = fileStatKey(path);
  const db = countStatements(
    openDatabase(path, { readOnly: options.readOnly ?? false }),
    (rows, meta) => {
      store.rowsWritten += rows;
      if (!meta) store.graphRowsWritten += rows;
    },
  );
  const store: SqliteGraphStore = {
    db,
    projectId: "",
    independentReads: true,
    fileStatusIndex: "",
    writeAheadLog: false,
    path: undefined,
    fileKey:
      before !== undefined && fileStatKey(path) === before ? before : undefined,
    sqliteVersion: options.sqliteVersion,
    libraryKnown: false,
    turnstile: undefined,
    turnstileFile: undefined,
    turnstileDepth: 0,
    indexRun: { state: "idle" },
    batching: false,
    batchOpen: undefined,
    rowsWritten: 0,
    graphRowsWritten: 0,
    transactionGraphRows: 0,
    finishedVersion: undefined,
    finishedGeneration: undefined,
    finishedWrote: false,
    finishedStale: false,
    finishedClaimed: false,
    finishedObserved: undefined,
    finishedClaimSequence: undefined,
    publishedSequence: undefined,
    decodedContexts: new Map(),
    pathWrites: [],
    readCheckpoint: undefined,
    statements: new Map(),
    writesWithoutLog: 0,
  };
  try {
    if (options.readOnly) {
      store.projectId = readGraphProject(db);
      if (projectId !== undefined && store.projectId !== projectId)
        throw Error("Graph belongs to a different project or has no identity");
      store.fileStatusIndex = fileStatusIndex(db);
      store.libraryKnown = true;
      return store;
    }
    store.path = path;
    growPageCache(db);
    db.exec("PRAGMA foreign_keys=ON");
    // No turnstile for a database in memory or named by a URI: only one
    // connection writes it, and the name is no path beside it.
    if (isDatabaseFile(path)) store.turnstileFile = `${path}-turnstile`;
    // C-37: an open that finds its schema and identity in place writes
    // nothing, so a query opened writable takes no write lock. Otherwise
    // the schema work is written before this connection has fixed its
    // journal, so it takes no turnstile, as before C-37.
    const inPlace =
      schemaCurrent(db) &&
      !!db.prepare("SELECT 1 FROM graph_meta WHERE key='project'").get();
    const entered = !inPlace && enterTurnstile(store);
    try {
      if (!inPlace)
        createGraphSchema(
          db,
          (action) => storeHooks.transaction(store, action),
          projectId,
        );
      store.fileStatusIndex = fileStatusIndex(db);
      store.libraryKnown = true;
    } finally {
      if (entered) leaveTurnstile(store);
    }
    store.projectId = db
      .prepare("SELECT value FROM graph_meta WHERE key='project'")
      .get()!.value as string;
    if (projectId !== undefined && projectId !== store.projectId)
      throw Error("Graph belongs to a different project");
    return store;
  } catch (error) {
    release(store);
    throw graphDamageError(error, path) ?? error;
  }
}
/** What taking turns to write needs of a store. */
export type WriteTurns = Pick<
  SqliteGraphStore,
  "writeAheadLog" | "turnstile" | "turnstileFile" | "turnstileDepth"
>;
export function openTurnstile(store: WriteTurns): DatabaseSync | null {
  if (store.turnstileFile === undefined) return null;
  if (store.turnstile === undefined)
    try {
      store.turnstile = openDatabase(store.turnstileFile);
      // SQLite opens a file it cannot write read-only, and a lock taken
      // through it does not exclude another writer: no turnstile then.
      accessSync(store.turnstileFile, constants.W_OK);
    } catch {
      store.turnstile?.close();
      store.turnstile = null;
    }
  return store.turnstile;
}
export function enterTurnstile(store: WriteTurns): boolean {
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
  if (!store.writeAheadLog || !openTurnstile(store)) return false;
  if (store.turnstileDepth === 0) beginImmediate(store.turnstile!);
  store.turnstileDepth++;
  return true;
}
export function leaveTurnstile(store: WriteTurns): void {
  if (--store.turnstileDepth === 0) store.turnstile!.exec("ROLLBACK");
}
/**
 * The writes' statements, each prepared once per connection and reused for
 * every row and every write (C-2; preparing them again for each file written
 * cost 35 s on a 32,000-file cold index). A statement prepared per row holds native memory, with
 * this schema's triggers compiled in, that V8 does not see, so it is not
 * freed promptly: hundreds of thousands per module write grew RSS by
 * gigabytes.
 */
export function writer(
  store: SqliteGraphStore,
): (sql: string) => StatementSync {
  const { statements } = store;
  return (sql) => {
    let statement = statements.get(sql);
    if (!statement) statements.set(sql, (statement = store.db.prepare(sql)));
    return statement;
  };
}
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
export function writeBatch<T>(
  store: SqliteGraphStore,
  action: () => Promise<T>,
): Promise<T> {
  return storeHooks.writeBatch(store, action);
}
export async function writeBatchUnhooked<T>(
  store: SqliteGraphStore,
  action: () => Promise<T>,
): Promise<T> {
  if (store.batching) return await action();
  store.batching = true;
  let result: T;
  try {
    result = await action();
  } catch (error) {
    endBatch(store, true);
    throw error;
  }
  endBatch(store, false);
  return result;
}
/**
 * Ends `writeBatch`, committing the open batch. A commit error is thrown
 * only when the action succeeded, so it never replaces the action's own.
 */
function endBatch(store: SqliteGraphStore, actionFailed: boolean): void {
  store.batching = false;
  if (store.batchOpen === undefined) return;
  try {
    commitTransaction(store);
  } catch (error) {
    if (!actionFailed) throw error;
  }
}
function totalChanges(store: SqliteGraphStore): number {
  return store.rowsWritten;
}
/**
 * Undoes the open write transaction. SQLite may already have rolled it
 * back itself (a full disk, an I/O error); then there is nothing to undo,
 * and the error that caused it is the one the caller reports.
 */
function rollback(store: SqliteGraphStore): void {
  store.batchOpen = undefined;
  if (store.db.isTransaction)
    try {
      store.db.exec("ROLLBACK");
    } catch {
      // The original error is reported.
    }
  // C-62: a claim whose first rows never committed is released.
  releaseClaim(store.db, store.indexRun);
}
/** A write that fails before it reaches SQL undoes the open batch too. */
export function failedWrite(store: SqliteGraphStore): void {
  if (store.batchOpen !== undefined) rollback(store);
}
export function transactionUnhooked(
  store: SqliteGraphStore,
  action: () => void,
): void {
  if (store.batchOpen !== undefined) return batchedWrite(store, action);
  beforeWrite(store);
  const entered = enterTurnstile(store);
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
    store.db.exec("PRAGMA temp_store=MEMORY");
    try {
      beginImmediate(store.db);
    } catch (error) {
      store.db.exec("PRAGMA temp_store=DEFAULT");
      throw error;
    }
  } finally {
    if (entered) leaveTurnstile(store);
  }
  try {
    store.db.exec("PRAGMA temp_store=DEFAULT");
    const run = store.indexRun;
    // Every commit of an index run first proves, under the write lock,
    // that no other run has written since it began: its first commit that
    // no other connection has committed at all since it began reading;
    // each later one that the mark is still its own. Otherwise it writes
    // nothing more.
    if (run.state === "pending") {
      if (
        storeHooks.commandDataVersion(store) !== run.version ||
        (!run.takeOver && indexRunMark(store.db) !== undefined)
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
        store.db
          .prepare("SELECT 1 FROM graph_meta WHERE key='command-complete'")
          .get() !== undefined;
      store.db
        .prepare(
          "INSERT INTO graph_meta VALUES ('index-run',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        )
        .run(run.id);
      // C-62: the claim starts a new generation; only the run holding the
      // newest one publishes (finishIndexRun, completeGraphCommandState).
      store.db
        .prepare(
          "INSERT INTO graph_meta VALUES ('index-generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1",
        )
        .run();
      run.generation = indexGeneration(store.db);
      advanceSequence(store.db);
      run.claimSequence = Number(
        store.db
          .prepare("SELECT value FROM graph_meta WHERE key='index-sequence'")
          .get()!.value,
      );
      // Only what must go now, for safety: the command completion (so no
      // verified reader takes the shortcut). `analysis-complete` stays
      // true until the run writes a graph row: the first one deletes it,
      // in that same transaction, through the invalidation trigger (and
      // explicitly below). A refused claim never touches it, so the next
      // index is incremental (manager's ruling after the measured cost).
      store.db
        .prepare(
          "DELETE FROM graph_meta WHERE key IN ('command-complete','completion-sequence')",
        )
        .run();
      // A cold index into an empty store builds the deferred indexes once
      // (the links' after its early rows, the rest as it finishes), instead
      // of row by row, and goes without the deferred triggers. A run taken
      // over may have stopped before it built the links', which this run's
      // writes look up, or restored the triggers, which they rely on.
      run.linkIndexesDeferred =
        !run.takeOver &&
        !store.db.prepare("SELECT 1 FROM graph_files LIMIT 1").get();
      run.triggersDeferred = run.linkIndexesDeferred;
      run.endIndexesDeferred = run.linkIndexesDeferred;
      if (run.triggersDeferred) dropDeferred(store.db);
      else if (run.takeOver) {
        restoreLinkIndexes(store.db);
        restoreEndIndexes(store.db);
        restoreTriggers(store.db);
      }
      const claimVersion = storeHooks.commandDataVersion(store);
      store.db.exec("COMMIT");
      count("index.claimCommits");
      run.state = "written";
      run.version = claimVersion;
      run.claimed = { protected: protectedCompletion };
      storeHooks.claimCommitted();
      // The transaction for the run's first rows, begun as any is,
      // through the turnstile (Opus review).
      const queued = enterTurnstile(store);
      store.db.exec("PRAGMA temp_store=MEMORY");
      try {
        beginImmediate(store.db);
      } finally {
        store.db.exec("PRAGMA temp_store=DEFAULT");
        if (queued) leaveTurnstile(store);
      }
      // Another connection may have committed between the two.
      if (indexRunMark(store.db) !== run.id) throw new GraphIndexTakenOver();
      checkClaimedCapture(store.indexRun);
      if (storeHooks.commandDataVersion(store) !== run.version)
        run.interleaved = true;
    } else if (run.state === "written") {
      if (indexRunMark(store.db) !== run.id) throw new GraphIndexTakenOver();
      if (run.claimed) checkClaimedCapture(store.indexRun);
      else verifyCapture(store.indexRun);
      // A writer that is not an index run: this run's result is no longer
      // its own, so it publishes no completion.
      if (storeHooks.commandDataVersion(store) !== run.version)
        run.interleaved = true;
    }
  } catch (error) {
    rollback(store);
    throw error;
  }
  store.transactionGraphRows = store.graphRowsWritten;
  if (store.batching && store.writeAheadLog && store.turnstile) {
    store.batchOpen = totalChanges(store);
    return batchedWrite(store, action);
  }
  try {
    action();
  } catch (error) {
    rollback(store);
    throw error;
  }
  commitTransaction(store);
}
/** One write inside the open batch, then its commit once the budget is met. */
function batchedWrite(store: SqliteGraphStore, action: () => void): void {
  try {
    action();
  } catch (error) {
    rollback(store);
    throw error;
  }
  if (totalChanges(store) - store.batchOpen! >= storeSettings.writeBatchRows)
    commitTransaction(store);
}
/** Commits the open write transaction and records it for the run. */
function commitTransaction(store: SqliteGraphStore): void {
  store.batchOpen = undefined;
  count("store.writeCommits");
  const run = store.indexRun;
  try {
    // Read under the write lock, before the commit: this connection's own
    // commit does not change it, another connection's later one does.
    // C-62: the first transaction that wrote graph rows ends the claim's
    // release on failure; an empty or meta-only one does not.
    const rows =
      run.state !== "idle" &&
      run.claimed !== undefined &&
      store.graphRowsWritten > store.transactionGraphRows;
    // The run's first graph rows: the stored analysis is no longer the
    // last finished run's (the trigger has removed the record already).
    if (rows)
      store.db
        .prepare("DELETE FROM graph_meta WHERE key='analysis-complete'")
        .run();
    const version =
      run.state === "idle" ? undefined : storeHooks.commandDataVersion(store);
    store.db.exec("COMMIT");
    if (run.state !== "idle") {
      run.state = "written";
      run.version = version!;
      if (rows) run.claimed = undefined;
    }
  } catch (error) {
    rollback(store);
    throw error;
  }
}
/**
 * C-62: called once a run's claim has committed, before the transaction
 * that holds its capture check and first rows begins. Nothing here;
 * tests stop a run at this point.
 */
export function claimCommittedUnhooked(): void {}
/**
 * Auto-sync: the store's revision, the sequence every committed change
 * advances (C-62): equal values mean the same graph, in any process.
 */
export function indexRevision(store: SqliteGraphStore): number {
  const value = store.db
    .prepare("SELECT value FROM graph_meta WHERE key='index-sequence'")
    .get()?.value;
  return value === undefined ? 0 : Number(value);
}
/** The store's data version (SQLite's `PRAGMA data_version`). */
export function commandDataVersion(store: SqliteGraphStore): number {
  return storeHooks.commandDataVersion(store);
}
export function commandDataVersionUnhooked(store: SqliteGraphStore): number {
  return Number(store.db.prepare("PRAGMA data_version").get()!.data_version);
}
export function close(store: SqliteGraphStore): void {
  try {
    // A writable connection that wrote nothing but found a log left by a
    // killed run still leaves the store at rest (C-6): a healthy store is
    // not touched.
    if (
      !store.writeAheadLog &&
      store.path !== undefined &&
      store.db.isOpen &&
      store.db.prepare("PRAGMA journal_mode").get()?.journal_mode === "wal"
    )
      beforeWrite(store);
    // The last connection checkpoints the log into the database (synced)
    // and the store is left with a rollback journal, as at rest before C-6.
    if (store.writeAheadLog && store.db.isOpen) closeWriteAheadLog(store.db);
  } finally {
    release(store);
  }
}
/** Closes the connections, first dropping the statements cached for them. */
function release(store: SqliteGraphStore): void {
  store.statements.clear();
  forgetStatements(store.db);
  store.turnstile?.close();
  store.db.close();
}
