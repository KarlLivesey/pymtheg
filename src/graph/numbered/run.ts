// SPDX-License-Identifier: MIT
// An index run from its claim to its finish. A first index parses every file
// (parsed.ts), writes each analysed file once (analysed.ts), sets what links
// point to (decisions.ts), and becomes the graph in one transaction. A later
// run edits the files that changed (edits.ts) and decides their links.
import { randomUUID } from "node:crypto";
import { compare } from "../identity.js";
import { GraphIndexTakenOver } from "../store-errors.js";
import {
  advanceSequence,
  indexGeneration,
  indexRunMark,
} from "../store-run-state.js";
import { emptyGraph, finishTables, givePagesBack } from "./schema.js";
import {
  beginWrites,
  commitWrites,
  statement,
  undoWrites,
  write,
  type Claim,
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
export const claimFirstIndex = (
  store: NumberedStore,
  verify?: Claim["verify"],
): boolean =>
  claim(store, verify, () => {
    if (isFinished(store)) return false;
    emptyGraph(store.db);
    store.readsAnalysed = false;
    store.changedFiles = undefined;
    return true;
  });

/**
 * Takes a finished graph for edits (edits.ts). `baseline` is the `runSequence`
 * the run read before it decided what to write: a graph another run changed
 * since then is not taken. Returns whether a run before this one did not
 * finish: its files may hold rows of either state, and all are to be written.
 * `verify` is asked under the lock of the first rows whether the files on disk
 * are still those the run read. If not, and the graph had a completion to
 * lose, the claim is given back and nothing is written.
 */
export function claimEdits(
  store: NumberedStore,
  baseline: number,
  verify?: Claim["verify"],
): boolean {
  claim(store, verify, (unfinished) => {
    if (!isFinished(store))
      throw Error("Edits need a graph whose first index has finished");
    if (runSequence(store) !== baseline) throw new GraphIndexTakenOver();
    store.changedFiles = new Set();
    // That run may have left some.
    store.librariesFreed = unfinished;
    return true;
  });
  return !!store.claim?.unfinished;
}
/** The number of times a run has taken or finished the graph. */
export const runSequence = (store: NumberedStore): number =>
  Number(
    statement(
      store,
      "SELECT value FROM graph_meta WHERE key='index-sequence'",
    ).get()?.value ?? 0,
  );

/** Marks the store as this run's in a transaction of its own, unless `take`
 * leaves it. The completion goes with it, and the generation is a new one. */
function claim(
  store: NumberedStore,
  verify: Claim["verify"],
  take: (unfinished: boolean) => boolean,
): boolean {
  commitWrites(store);
  beginWrites(store);
  try {
    const unfinished = indexRunMark(store.db) !== undefined;
    if (!take(unfinished)) {
      undoWrites(store);
      return false;
    }
    // Another run may have changed what these stand for.
    store.numbers.library.clear();
    store.numbers.symbol.clear();
    const { changes } = statement(
      store,
      "DELETE FROM graph_meta WHERE key IN ('command-complete','completion-sequence')",
    ).run();
    const run = randomUUID();
    statement(
      store,
      "INSERT OR REPLACE INTO graph_meta VALUES ('index-run',?),('index-generation',?)",
    ).run(run, String(indexGeneration(store.db) + 1));
    advanceSequence(store.db);
    commitWrites(store);
    store.run = run;
    store.claim = { guarded: !!changes, unfinished, verify };
    store.captureStale = false;
    return true;
  } catch (error) {
    undoWrites(store);
    throw error;
  }
}

/** Ends the run that holds the store and records, for each module, what its
 * analysis was completed with (`readCompletedAnalysis`). */
function endRun(
  store: NumberedStore,
  completed: ReadonlyMap<string, string>,
): void {
  statement(store, "DELETE FROM graph_meta WHERE key='index-run'").run();
  if (completed.size)
    statement(
      store,
      "INSERT OR REPLACE INTO graph_meta VALUES ('analysis-complete',?)",
    ).run(JSON.stringify([...completed].sort(([a], [b]) => compare(a, b))));
  advanceSequence(store.db);
}
/** Finishes a run of edits whose files are all written and decided. */
export function finishEdits(
  store: NumberedStore,
  completed: ReadonlyMap<string, string> = new Map(),
): void {
  write(store, () => {
    if (store.librariesFreed)
      statement(
        store,
        "DELETE FROM library WHERE NOT EXISTS (SELECT 1 FROM library_use u WHERE u.library=library.id)",
      ).run();
    endRun(store, completed);
    return 0;
  });
  commitWrites(store);
  store.run = undefined;
  store.claim = undefined;
  store.librariesFreed = false;
}

/**
 * Finishes a first index whose files are all analysed and decided: a reader
 * sees the parsed files or the finished graph, never part of either.
 */
export function finishFirstIndex(
  store: NumberedStore,
  completed: ReadonlyMap<string, string> = new Map(),
): void {
  write(store, () => {
    const open = statement(
      store,
      "SELECT path FROM file WHERE id NOT IN (SELECT id FROM result) LIMIT 1",
    ).get();
    if (open) throw Error(`${String(open.path)} has not been analysed`);
    finishTables(store.db);
    store.db.exec("INSERT INTO graph_meta VALUES ('index-completed','1')");
    endRun(store, completed);
    return 0;
  });
  commitWrites(store);
  store.run = undefined;
  store.claim = undefined;
  givePagesBack(store.db);
}
