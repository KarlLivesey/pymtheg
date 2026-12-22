// SPDX-License-Identifier: MIT
// A first index from its claim to its finish. It parses every file
// (parsed.ts), writes each analysed file once (analysed.ts), sets what links
// point to (decisions.ts), and becomes the graph in one transaction.
import { randomUUID } from "node:crypto";
import { advanceSequence } from "../store-run-state.js";
import { emptyGraph, finishTables } from "./schema.js";
import {
  beginWrites,
  commitWrites,
  statement,
  undoWrites,
  write,
  type NumberedStore,
} from "./store.js";

/** Whether a first index has finished. Until then only parsed files answer. */
export const isFinished = (store: NumberedStore): boolean =>
  !!statement(
    store,
    "SELECT 1 FROM graph_meta WHERE key='index-completed'",
  ).get();

/**
 * Takes the store for a first index, or returns false when it holds a
 * finished one. A run that did not finish, stopped or still writing, loses
 * the store: its analysed rows go, its parsed files stay (`keepParsedFiles`),
 * and it writes nothing more.
 */
export function claimFirstIndex(store: NumberedStore): boolean {
  commitWrites(store);
  beginWrites(store);
  try {
    if (isFinished(store)) {
      undoWrites(store);
      return false;
    }
    emptyGraph(store.db);
    store.numbers.library.clear();
    store.numbers.symbol.clear();
    const run = randomUUID();
    statement(
      store,
      "INSERT OR REPLACE INTO graph_meta VALUES ('index-run',?)",
    ).run(run);
    advanceSequence(store.db);
    commitWrites(store);
    store.run = run;
    return true;
  } catch (error) {
    undoWrites(store);
    throw error;
  }
}

/**
 * Finishes a first index whose files are all analysed and decided: a reader
 * sees the parsed files or the finished graph, never part of either.
 */
export function finishFirstIndex(store: NumberedStore): void {
  write(store, () => {
    const open = statement(
      store,
      "SELECT path FROM file WHERE id NOT IN (SELECT id FROM result) LIMIT 1",
    ).get();
    if (open) throw Error(`${String(open.path)} has not been analysed`);
    finishTables(store.db);
    store.db.exec(
      `DELETE FROM graph_meta WHERE key='index-run';
       INSERT INTO graph_meta VALUES ('index-completed','1');`,
    );
    advanceSequence(store.db);
    return 0;
  });
  commitWrites(store);
  store.run = undefined;
  // The pages of the parsed files that the graph did not take over.
  store.db.exec("PRAGMA incremental_vacuum");
}
