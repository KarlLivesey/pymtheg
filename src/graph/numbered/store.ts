// SPDX-License-Identifier: MIT
// A graph stored by number: its connection, its write transactions, and the
// numbers it gives to files and words.
import { randomUUID } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import {
  closeWriteAheadLog,
  isDatabaseFile,
  openDatabase,
  openWriteAheadLog,
} from "../../storage/local.js";
import { beginImmediate } from "../../storage/write-lock.js";
import {
  enterTurnstile,
  growPageCache,
  leaveTurnstile,
  type WriteTurns,
} from "../store-connection.js";
import { GraphIndexTakenOver } from "../store-errors.js";
import { storeSettings } from "../store-hooks.js";
import { indexRunMark } from "../store-run-state.js";
import type { ContextFile, GraphFile } from "../types.js";
import {
  byPublicId,
  createTables,
  givePagesBack,
  NUMBERED_SCHEMA,
} from "./schema.js";
import { idBytes, newFileNumber } from "./keys.js";
import { textColumn } from "./text.js";

export interface NumberedStore extends WriteTurns {
  readonly db: DatabaseSync;
  readonly projectId: string;
  /** The mark of this connection's index run, while it has one. */
  run: string | undefined;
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

/** Opens the graph at `path`, creating it for a writer when it is new. */
export function openNumberedStore(
  path: string,
  projectId?: string,
  options: { readOnly?: boolean } = {},
): NumberedStore {
  const readOnly = options.readOnly ?? false;
  const db = openDatabase(path, { readOnly });
  try {
    let writeAheadLog = false;
    if (!readOnly) {
      growPageCache(db);
      // Before the first page is written: the pages of a finished index's
      // parsed files can then be given back. On an existing store this would
      // wait for another writer.
      if (!isCreated(db)) db.exec("PRAGMA auto_vacuum=INCREMENTAL");
      writeAheadLog = openWriteAheadLog(db, path);
      createOnce(db, projectId);
      // A run stopped between its finish and this.
      givePagesBack(db);
    }
    const meta = (key: string) =>
      db.prepare("SELECT value FROM graph_meta WHERE key=?").get(key)?.value;
    if (meta("schema") !== NUMBERED_SCHEMA)
      throw Error("Unsupported graph schema; rebuild the index");
    const stored = meta("project") as string;
    if (projectId !== undefined && projectId !== stored)
      throw Error("Graph belongs to a different project");
    return {
      db,
      projectId: stored,
      run: undefined,
      openRows: undefined,
      statements: new Map(),
      numbers: { word: new Map(), library: new Map(), symbol: new Map() },
      words: new Map(),
      readsAnalysed: false,
      readers: 0,
      readCheckpoint: undefined,
      decodedContexts: new Map(),
      writeAheadLog,
      turnstile: undefined,
      turnstileFile:
        !readOnly && isDatabaseFile(path) ? `${path}-turnstile` : undefined,
      turnstileDepth: 0,
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

const isCreated = (db: DatabaseSync) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE name='graph_meta'").get();
function createOnce(db: DatabaseSync, projectId: string | undefined): void {
  if (isCreated(db)) return;
  beginImmediate(db);
  try {
    // Another process may have created it while this one waited.
    if (!isCreated(db)) {
      db.exec(
        "CREATE TABLE graph_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)",
      );
      createTables(db);
      db.prepare(
        "INSERT INTO graph_meta VALUES ('schema',?),('project',?)",
      ).run(NUMBERED_SCHEMA, projectId ?? randomUUID());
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
    if (store.writeAheadLog) closeWriteAheadLog(store.db);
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
    }
    store.openRows! += action();
  } catch (error) {
    undoWrites(store);
    throw error;
  }
  if (store.openRows! >= storeSettings.writeBatchRows) commitWrites(store);
}
/** Takes the write lock, in turn: a waiting writer goes before the next
 * transaction of the one it waits for. */
export function beginWrites(store: NumberedStore): void {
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
    store.db.exec("COMMIT");
    store.openRows = undefined;
  } catch (error) {
    undoWrites(store);
    throw error;
  }
}
export function undoWrites(store: NumberedStore): void {
  if (store.openRows === undefined) return;
  store.openRows = undefined;
  store.readsAnalysed = false;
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
  const known = store.numbers.symbol.get(id);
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
/** The file's number, with its text and what it was read as stored under it.
 * Text already there is not written again. */
export function writeFile(store: NumberedStore, file: GraphFile): number {
  const path = textColumn(file.path);
  const text = textColumn(file.text);
  const version = textColumn(file.version);
  const { hash } = file;
  const module = wordNumber(store, file.module);
  const known = statement(store, "SELECT id,hash FROM file WHERE path=?").get(
    path,
  );
  if (!known) {
    const id = newFileNumber(
      Number(
        statement(
          store,
          "INSERT INTO file(path,module,hash,version) VALUES (?,?,?,?)",
        ).run(path, module, hash, version).lastInsertRowid,
      ),
    );
    statement(store, "INSERT INTO source VALUES (?,?)").run(id, text);
    return id;
  }
  const id = Number(known.id);
  statement(store, "UPDATE file SET module=?,hash=?,version=? WHERE id=?").run(
    module,
    hash,
    version,
    id,
  );
  if (known.hash !== hash)
    statement(store, "UPDATE source SET text=? WHERE id=?").run(text, id);
  return id;
}
