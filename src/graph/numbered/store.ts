// SPDX-License-Identifier: MIT
// A graph stored by number: its connection, its write transactions, and the
// numbers it gives to files and words.
import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { isDatabaseFile, openDatabase } from "../../storage/local.js";
import { beginImmediate } from "../../storage/write-lock.js";
import {
  chooseJournal,
  enterTurnstile,
  fileStatKey,
  growPageCache,
  leaveJournal,
  leaveTurnstile,
  type WriteTurns,
} from "../store-connection.js";
import {
  graphDamageError,
  GraphIndexStale,
  GraphIndexTakenOver,
  GraphIndexUnborn,
} from "../store-errors.js";
import { storeSettings } from "../store-hooks.js";
import { withPlainPaths } from "../store-search.js";
import {
  advanceSequence,
  indexRunMark,
  type RunBaseline,
} from "../store-run-state.js";
import type { ContextFile, HeldLinks } from "../types.js";
import type { Decided } from "./decided-files.js";
import { CLEAN_MARK } from "./old-messages.js";
import {
  addFactKeys,
  byPublicId,
  createTables,
  givePagesBack,
  NUMBERED_SCHEMA,
  refreshPairs,
} from "./schema.js";
import { idBytes } from "./keys.js";
import { stopPoints } from "./stop-points.js";
import { textColumn } from "./text.js";

export interface NumberedStore extends WriteTurns {
  readonly db: DatabaseSync;
  readonly projectId: string;
  /** The file this connection opened (as SqliteGraphStore.fileKey). */
  readonly fileKey: string | undefined;
  /** What this connection's index run found as it began (index-run.ts). */
  indexRun: { state: "idle" } | PendingRun;
  /** How its last finished run left the store (completion.ts). */
  lastRun: LastRun | undefined;
  /** The sequence value of the completion it last published or found. */
  publishedSequence: string | undefined;
  /** The paths it wrote, in order (as SqliteGraphStore.pathWrites). */
  readonly pathWrites: string[];
  /** Whether what the run read is still what is on disk: asked once, under
   * the lock of the first rows its claim is followed by. */
  verify: (() => boolean) | undefined;
  /** A run whose files changed goes on, also when that costs a completion. */
  staleGoesOn: boolean;
  /** The mark of this connection's index run, while it has one. */
  run: string | undefined;
  /** The run's claim, until its first rows are committed (run.ts). */
  claim: Claim | undefined;
  /** What the run read is no longer what is on disk: it writes its rows, and
   * publishes no completion. */
  captureStale: boolean;
  /** The files whose links the open transaction of an edit changed; undefined
   * in a first index, which counts its links as it finishes. */
  changedFiles: Set<number> | undefined;
  /** A first index's links that are not decided yet (held-links.ts), and the
   * files whose links the open transaction wrote: held until it commits. */
  heldLinks: HeldLinks | undefined;
  readonly filesLinked: Set<number>;
  /** A first index's files that are to be written with their links. */
  decided: Decided | undefined;
  /** An edit removed a link to a library that nothing else may use. */
  librariesFreed: boolean;
  /** Rows written in the open transaction; undefined when none is open. */
  openRows: number | undefined;
  /** Each statement, prepared once. */
  readonly statements: Map<string, StatementSync>;
  /** Numbers already looked up, by word, library and public symbol id. */
  readonly numbers: Record<"word" | "library" | "symbol", Map<string, number>>;
  /** The text of each word read so far, by its number. */
  readonly words: Map<number, string>;
  /** Reads take the analysed files (read.ts): the index has finished, or it
   * is this connection's and has written them all. */
  readsAnalysed: boolean;
  /** The reads sharing the state of the database they hold (read.ts). */
  readers: number;
  /** Called at each read, so that a cancel is acted on at the next. */
  readCheckpoint: (() => void) | undefined;
  /** Decoded context files by stored body (see `contexts`). */
  readonly decodedContexts: Map<string, ContextFile>;
}

export interface Claim {
  /** It removed a published completion, which a stale capture must not cost. */
  readonly guarded: boolean;
  /** The run before did not finish: the graph may hold rows of either state. */
  readonly unfinished: boolean;
}
export interface PendingRun extends RunBaseline {
  readonly state: "pending";
  /** No index has finished: the run writes a whole graph. */
  readonly first: boolean;
  /** `runSequence` and `leftState` as the run began. */
  readonly sequence: number;
  readonly left: string;
}
export interface LastRun {
  /** `runSequence` as it ended: the graph is the run's while it is this. */
  sequence: number;
  /** `leftState` as it ended. */
  left: string;
  readonly claimed: boolean;
  /** Its files changed after it read them. */
  readonly stale: boolean;
  readonly observedCompletion: string | null;
}

/** Opens the graph at `path`, creating it for a writer when it is new. */
export function openNumberedStore(
  path: string,
  projectId?: string,
  options: { readOnly?: boolean } = {},
): NumberedStore {
  const readOnly = options.readOnly ?? false;
  const before = fileStatKey(path);
  const db = openDatabase(path, { readOnly });
  withPlainPaths(db);
  try {
    if (!readOnly) {
      growPageCache(db);
      // Before the first page is written: the pages of a finished index's
      // parsed files can then be given back. On an existing store this would
      // wait for another writer.
      if (!isCreated(db)) db.exec("PRAGMA auto_vacuum=INCREMENTAL");
      createOnce(db, projectId);
      // A run stopped between its finish and this.
      givePagesBack(db);
    }
    const stored = readGraphProject(db);
    if (projectId !== undefined && projectId !== stored)
      throw Error("Graph belongs to a different project");
    return {
      db,
      projectId: stored,
      fileKey:
        before !== undefined && fileStatKey(path) === before
          ? before
          : undefined,
      indexRun: { state: "idle" },
      lastRun: undefined,
      publishedSequence: undefined,
      pathWrites: [],
      verify: undefined,
      staleGoesOn: false,
      run: undefined,
      claim: undefined,
      captureStale: false,
      changedFiles: undefined,
      heldLinks: undefined,
      filesLinked: new Set(),
      decided: undefined,
      librariesFreed: false,
      openRows: undefined,
      statements: new Map(),
      numbers: { word: new Map(), library: new Map(), symbol: new Map() },
      words: new Map(),
      readsAnalysed: false,
      readers: 0,
      readCheckpoint: undefined,
      decodedContexts: new Map(),
      path: readOnly ? undefined : path,
      sqliteVersion: undefined,
      writeAheadLog: false,
      writesWithoutLog: 0,
      turnstile: undefined,
      turnstileFile:
        !readOnly && isDatabaseFile(path) ? `${path}-turnstile` : undefined,
      turnstileDepth: 0,
    };
  } catch (error) {
    db.close();
    throw graphDamageError(error, path) ?? error;
  }
}

/** The project a graph belongs to, once its schema is known to be this one. */
export function readGraphProject(db: DatabaseSync): string {
  if (!db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get())
    throw new GraphIndexUnborn();
  if (!isCreated(db) || metaOf(db, "schema") !== NUMBERED_SCHEMA)
    throw Error("Unsupported graph schema; rebuild the index");
  const project = metaOf(db, "project");
  if (typeof project !== "string")
    throw Error("Graph has no project identity; rebuild the index");
  return project;
}
/** Whether a table, an index or a trigger has this name. */
const has = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get(name);
const isCreated = (db: DatabaseSync) => has(db, "graph_meta");
const metaOf = (db: DatabaseSync, key: string) =>
  db.prepare("SELECT value FROM graph_meta WHERE key=?").get(key)?.value;
/** Whether a graph lacks what this version adds to those of its schema. */
const lacksFactKeys = (db: DatabaseSync) =>
  metaOf(db, "schema") === NUMBERED_SCHEMA &&
  !(
    has(db, "fact_key") &&
    has(db, "fact_key_gone") &&
    (metaOf(db, "graph-finished") === undefined || has(db, "fact_key_file"))
  );
function createOnce(db: DatabaseSync, projectId: string | undefined): void {
  if (isCreated(db) && !lacksFactKeys(db)) return;
  beginImmediate(db);
  try {
    // Another process may have done it while this one waited.
    if (isCreated(db)) {
      if (lacksFactKeys(db))
        addFactKeys(db, metaOf(db, "graph-finished") !== undefined);
    } else {
      db.exec(
        "CREATE TABLE graph_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
      );
      createTables(db);
      db.prepare(
        "INSERT INTO graph_meta VALUES ('schema',?),('project',?)",
      ).run(NUMBERED_SCHEMA, projectId ?? randomUUID());
      db.exec(CLEAN_MARK);
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/** Closes the store; what an open transaction wrote is undone. */
export function closeNumberedStore(store: NumberedStore): void {
  undoWrites(store);
  store.statements.clear();
  try {
    leaveJournal(store);
  } finally {
    store.turnstile?.close();
    store.db.close();
  }
}

/** The store's statement for this SQL text. */
export function statement(store: NumberedStore, sql: string): StatementSync {
  let found = store.statements.get(sql);
  if (!found) store.statements.set(sql, (found = store.db.prepare(sql)));
  return found;
}

/**
 * Runs one write of the index run that holds the store. Writes share a
 * transaction until it holds enough rows (`storeSettings.writeBatchRows`), or
 * `commitWrites` ends it. A transaction begins only while the run still holds
 * the store: a run that another took over writes nothing more. One that fails
 * is undone with the writes that share its transaction.
 */
export function write(store: NumberedStore, action: () => number): void {
  try {
    if (store.openRows === undefined) {
      beginWrites(store);
      if (store.run === undefined || indexRunMark(store.db) !== store.run)
        throw new GraphIndexTakenOver();
      if (store.claim) firstWrite(store, store.claim);
    }
    store.openRows! += action();
    stopPoints.reached?.("wrote", store);
  } catch (error) {
    undoWrites(store);
    releaseClaim(store);
    throw error;
  }
  if (store.openRows! >= storeSettings.writeBatchRows) commitWrites(store);
}
/** Under the lock of a run's first rows: checks what it read, and takes back
 * what the last run says of its analysis. */
function firstWrite(store: NumberedStore, claim: Claim): void {
  const { verify } = store;
  store.verify = undefined;
  stopPoints.reached?.("capture", store);
  if (verify && !verify()) {
    if (claim.guarded && !store.staleGoesOn) throw new GraphIndexStale();
    store.captureStale = true;
  }
  stopPoints.reached?.("captured", store);
  statement(
    store,
    "DELETE FROM graph_meta WHERE key='analysis-complete'",
  ).run();
}
/** Gives the store back when a run's first rows were not written: the graph
 * is as it was, without the completion the claim removed. One that an earlier
 * run left unfinished keeps the mark that says so. */
function releaseClaim(store: NumberedStore): void {
  if (!store.claim || store.claim.unfinished) return;
  store.claim = undefined;
  try {
    inOneWrite(store, () => {
      if (indexRunMark(store.db) !== store.run) return;
      statement(store, "DELETE FROM graph_meta WHERE key='index-run'").run();
      advanceSequence(store.db);
    });
  } catch {
    // The failure that led here is reported.
  }
  store.run = undefined;
}
/** Runs a write of the run records in a transaction of its own. */
export function inOneWrite<T>(store: NumberedStore, action: () => T): T {
  beginWrites(store);
  try {
    const result = action();
    commitWrites(store);
    return result;
  } catch (error) {
    undoWrites(store);
    throw error;
  }
}
/** Takes the write lock, in turn: a waiting writer goes before the next
 * transaction of the one it waits for. */
export function beginWrites(store: NumberedStore): void {
  chooseJournal(store);
  const entered = enterTurnstile(store);
  try {
    beginImmediate(store.db);
    store.openRows = 0;
  } finally {
    if (entered) leaveTurnstile(store);
  }
}
export function commitWrites(store: NumberedStore): void {
  if (store.openRows === undefined) return;
  try {
    for (const file of store.changedFiles ?? [])
      refreshPairs((sql) => statement(store, sql), file);
    store.changedFiles?.clear();
    store.db.exec("COMMIT");
    for (const file of store.filesLinked) store.heldLinks?.release(file);
    store.filesLinked.clear();
    stopPoints.reached?.("committed", store);
    // The graph is no longer as the claim found it, however few rows changed.
    store.claim = undefined;
    store.openRows = undefined;
  } catch (error) {
    undoWrites(store);
    releaseClaim(store);
    throw error;
  }
}
export function undoWrites(store: NumberedStore): void {
  if (store.openRows === undefined) return;
  store.openRows = undefined;
  store.readsAnalysed = false;
  store.changedFiles?.clear();
  store.filesLinked.clear();
  store.decided = undefined;
  // Some of these may have been given in the transaction.
  for (const known of Object.values(store.numbers)) known.clear();
  store.words.clear();
  // SQLite undoes it by itself on a full disk or an I/O error.
  if (store.db.isTransaction) store.db.exec("ROLLBACK");
}

/** How many numbers of one kind are remembered before starting again. */
const KNOWN_NUMBERS = 50_000;
/** The number `find` gives for `key`, remembered. */
export function numberOf(
  known: Map<string, number>,
  key: string,
  find: () => number,
): number {
  let number = known.get(key);
  if (number === undefined) {
    if (known.size >= KNOWN_NUMBERS) known.clear();
    known.set(key, (number = find()));
  }
  return number;
}
/** The number of a kind or module, given one at its first use. */
export function wordNumber(store: NumberedStore, text: string): number {
  const known = store.numbers.word.get(text);
  if (known !== undefined) return known;
  return numberOf(store.numbers.word, text, () =>
    Number(
      statement(store, "SELECT id FROM word WHERE text=?").get(textColumn(text))
        ?.id ??
        statement(store, "INSERT INTO word(text) VALUES (?)").run(
          textColumn(text),
        ).lastInsertRowid,
    ),
  );
}
/** The key of an analysed symbol, by its public id. */
export function symbolNumber(store: NumberedStore, id: string): number {
  const known = store.decided?.rows.get(id) ?? store.numbers.symbol.get(id);
  if (known !== undefined) return known;
  return numberOf(store.numbers.symbol, id, () => {
    const row = statement(
      store,
      `SELECT id FROM symbol WHERE ${byPublicId}`,
    ).get(idBytes(id));
    if (!row) throw Error("A link names a symbol that is not in the graph");
    return Number(row.id);
  });
}
export function fileNumber(
  store: NumberedStore,
  path: string,
): number | undefined {
  const row = statement(store, "SELECT id FROM file WHERE path=?").get(
    textColumn(path),
  );
  return row && Number(row.id);
}
