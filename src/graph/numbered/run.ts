// SPDX-License-Identifier: MIT
// An index run from its claim to its finish. A first index parses every file
// (parsed.ts), writes each analysed file once (analysed.ts), sets what links
// point to (decisions.ts), and becomes the graph in one transaction. A later
// run edits the files that changed (edits.ts) and decides their links.
import { randomUUID } from "node:crypto";
import { GraphIndexTakenOver } from "../store-errors.js";
import { indexRevision } from "../store-connection.js";
import {
  advanceSequence,
  indexRunMark,
  markRun,
  recordFinish,
} from "../store-run-state.js";
import { linkRemaining } from "./decisions.js";
import { emptyGraph, finishTables, givePagesBack } from "./schema.js";
import {
  commitWrites,
  inOneWrite,
  statement,
  write,
  type NumberedStore,
} from "./store.js";

/** Whether a first index has finished. Until then only parsed files answer. */
export const isFinished = (store: NumberedStore): boolean =>
  !!statement(
    store,
    "SELECT 1 FROM graph_meta WHERE key='graph-finished'",
  ).get();

/**
 * Takes the store for a first index, or returns false when it holds a
 * finished one. A run that did not finish, stopped or still writing, loses
 * the store: its analysed rows go, its parsed files stay (`keepParsedFiles`),
 * and it writes nothing more. `baseline` is the `runSequence` the run read
 * before it decided what to write: a store another run changed since then is
 * not taken.
 */
export const claimFirstIndex = (
  store: NumberedStore,
  baseline = runSequence(store),
): boolean =>
  claim(store, baseline, () => {
    if (isFinished(store)) return false;
    emptyGraph(store.db);
    store.readsAnalysed = false;
    store.changedFiles = undefined;
    for (const file of store.heldLinks?.files() ?? [])
      store.heldLinks!.release(file);
    return true;
  });

/**
 * Takes a finished graph for edits (edits.ts), as `claimFirstIndex` does.
 * Returns whether a run before this one did not finish: its files may hold
 * rows of either state, and all are to be written. `store.verify` is asked
 * under the lock of the first rows. If the files changed, and the graph had a
 * completion to lose, the claim is given back and nothing is written.
 */
export function claimEdits(store: NumberedStore, baseline: number): boolean {
  claim(store, baseline, (unfinished) => {
    if (!isFinished(store))
      throw Error("Edits need a graph whose first index has finished");
    store.changedFiles = new Set();
    // That run may have left some.
    store.librariesFreed = unfinished;
    return true;
  });
  return !!store.claim?.unfinished;
}
/** The number of times a run has taken, finished or completed the graph.
 * Nobody writes a graph by number but in a run that took it. */
export const runSequence = (store: NumberedStore): number =>
  indexRevision(store);

/** `runSequence` with the last finished run's own mark: a copy of the store
 * that went another way may have come to the same number, never to both. */
export const leftState = (
  store: NumberedStore,
  sequence = runSequence(store),
  run = statement(
    store,
    "SELECT value FROM graph_meta WHERE key='last-run'",
  ).get()?.value,
): string => `${sequence} ${String(run)}`;

/** Marks the store as this run's in a transaction of its own, unless `take`
 * leaves it. */
function claim(
  store: NumberedStore,
  baseline: number,
  take: (unfinished: boolean) => boolean,
): boolean {
  commitWrites(store);
  const run = randomUUID();
  const claimed = inOneWrite(store, () => {
    if (runSequence(store) !== baseline) throw new GraphIndexTakenOver();
    const unfinished = indexRunMark(store.db) !== undefined;
    if (!take(unfinished)) return;
    // Another run may have changed what these stand for.
    store.numbers.library.clear();
    store.numbers.symbol.clear();
    return { guarded: markRun(store.db, run), unfinished };
  });
  if (!claimed) return false;
  store.run = run;
  store.claim = claimed;
  return true;
}

/** What each module's analysis was completed with (`readCompletedAnalysis`),
 * or null when a module failed: the graph is what there is, and stays marked
 * for the next run to write again. */
type Completed = ReadonlyMap<string, string> | null;
/** Writes the end of a run as its last write, and gives the `runSequence` the
 * graph is left at. */
function endRun(
  store: NumberedStore,
  completed: Completed,
  last: () => void,
): number {
  let sequence = 0;
  write(store, () => {
    last();
    if (completed) recordFinish(store.db, completed);
    advanceSequence(store.db);
    statement(
      store,
      "INSERT OR REPLACE INTO graph_meta VALUES ('last-run',?)",
    ).run(store.run!);
    sequence = runSequence(store);
    return 0;
  });
  commitWrites(store);
  store.run = undefined;
  store.claim = undefined;
  return sequence;
}
/** Finishes a run of edits whose files are all written and decided. */
export function finishEdits(
  store: NumberedStore,
  completed: Completed = new Map(),
): number {
  const sequence = endRun(store, completed, () => {
    if (store.librariesFreed)
      statement(
        store,
        "DELETE FROM library WHERE NOT EXISTS (SELECT 1 FROM library_use u WHERE u.library=library.id)",
      ).run();
  });
  store.librariesFreed = false;
  return sequence;
}

/**
 * Finishes a first index whose files are all analysed and decided: a reader
 * sees the parsed files or the finished graph, never part of either.
 */
export function finishFirstIndex(
  store: NumberedStore,
  completed: Completed = new Map(),
): number {
  linkRemaining(store);
  const sequence = endRun(store, completed, () => {
    const open = statement(
      store,
      "SELECT path FROM file WHERE id NOT IN (SELECT id FROM result) LIMIT 1",
    ).get();
    if (open) throw Error(`${String(open.path)} has not been analysed`);
    finishTables(store.db);
    store.db.exec("INSERT INTO graph_meta VALUES ('graph-finished','1')");
  });
  givePagesBack(store.db);
  return sequence;
}
