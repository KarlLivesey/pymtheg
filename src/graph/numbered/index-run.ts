// SPDX-License-Identifier: MIT
// The indexer's run on a graph stored by number: what it finds as it begins,
// its claim just before its first rows, its finish, and the completion record
// published after it. The records are those of the store in use
// (store-runs.ts). Whether the graph is still this run's is one comparison:
// `runSequence` moves with everything anyone writes.
import {
  encodeCompletion,
  hasCompletion,
  keepDecoded,
  readBaseline,
  standingCompletion,
  synced,
  withdrawCompletion,
  writeCompletion,
} from "../store-runs.js";
import { chooseJournal } from "../store-connection.js";
import { stopPoints } from "./stop-points.js";
import { hasRustToolchainLinks } from "./read-links.js";
import { holdState } from "./read.js";
import {
  claimEdits,
  claimFirstIndex,
  finishEdits,
  finishFirstIndex,
  isFinished,
  leftState,
  runSequence,
} from "./run.js";
import { forgetOldMessages } from "./schema.js";
import { inOneWrite, type NumberedStore } from "./store.js";

/** Begins a run, which writes nothing yet. It takes over at once from a run
 * that did not finish, and then returns true: every file is to be written. */
export function beginIndexRun(store: NumberedStore): boolean {
  stopPoints.reached?.("begin", store);
  const letGo = holdState(store);
  try {
    store.indexRun = {
      ...readBaseline(store, () => hasRustToolchainLinks(store)),
      state: "pending",
      first: !isFinished(store),
      sequence: runSequence(store),
      left: leftState(store),
    };
  } finally {
    letGo();
  }
  store.run = undefined;
  store.claim = undefined;
  store.verify = undefined;
  store.captureStale = false;
  if (store.indexRun.takeOver) claimIndexRun(store);
  return store.indexRun.takeOver;
}
/** Sets what the run checks under the lock of its first rows: that what it
 * read is still what is on disk. A run that would read the same again if it
 * stopped is to `goOn`: the next one takes what changed. */
export function verifyIndexCapture(
  store: NumberedStore,
  verify: () => boolean,
  goOn = false,
): void {
  store.verify = verify;
  store.staleGoesOn = goOn;
}
/** `leftState` as this connection's index run began, and as its last finished
 * one left it: the graph is unchanged while it is that. */
export const baselineState = ({ indexRun }: NumberedStore) =>
  indexRun.state === "idle" ? undefined : indexRun.left;
export const finishedState = ({ lastRun }: NumberedStore) => lastRun?.left;
/** Takes the store for the run, unless it has it. */
export function claimIndexRun(store: NumberedStore): void {
  const run = store.indexRun;
  if (run.state === "idle")
    throw Error("A graph by number is written in an index run");
  if (store.run !== undefined) return;
  stopPoints.reached?.("claim", store);
  if (run.first) claimFirstIndex(store, run.sequence);
  else claimEdits(store, run.sequence);
  stopPoints.reached?.("claimed", store);
}
/** Whether the run writes a whole graph and has not written all its files. */
export const awaitsFiles = ({ indexRun, readsAnalysed }: NumberedStore) =>
  indexRun.state !== "idle" && indexRun.first && !readsAnalysed;

/** Ends the run. One that wrote nothing leaves the store as it was; an
 * `incomplete` one leaves its mark. */
export function finishIndexRun(
  store: NumberedStore,
  incomplete = false,
  completed: ReadonlyMap<string, string> = new Map(),
): void {
  const run = store.indexRun;
  if (run.state === "idle") return;
  stopPoints.reached?.("finish", store);
  try {
    // An empty project has a finished graph too.
    if (incomplete || run.first) claimIndexRun(store);
    const mark = store.run;
    const claimed = mark !== undefined;
    const finish = run.first ? finishFirstIndex : finishEdits;
    const sequence = claimed
      ? finish(store, incomplete ? null : completed)
      : run.sequence;
    store.lastRun = {
      sequence,
      left: claimed ? leftState(store, sequence, mark) : run.left,
      claimed,
      stale: incomplete || store.captureStale,
      observedCompletion: run.observedCompletion,
    };
  } finally {
    store.indexRun = { state: "idle" };
    store.verify = undefined;
  }
}

/**
 * Publishes the completion of the last finished run, and says whether the
 * graph has it now. It is refused when the run's files changed after it read
 * them, and when anyone wrote the graph after it. The same record published
 * again writes nothing. `alongside` writes what goes with a new one.
 */
export function completeGraphCommandState(
  store: NumberedStore,
  state: unknown,
  alongside?: () => void,
): boolean {
  stopPoints.reached?.("publish", store);
  store.publishedSequence = undefined;
  const run = store.lastRun;
  if (!run || run.stale) return false;
  const current = () => runSequence(store) === run.sequence;
  const { encoded, decoded } = encodeCompletion(store, state);
  const standing = standingCompletion(store, encoded);
  let published = false;
  if (standing && current()) {
    store.publishedSequence = standing.sequence;
    published = true;
  } else {
    chooseJournal(store);
    synced(store, () => {
      published = inOneWrite(store, () => {
        if (!current()) return false;
        store.publishedSequence = writeCompletion(store, encoded, state);
        alongside?.();
        run.sequence = runSequence(store);
        return true;
      });
    });
  }
  if (published) {
    keepDecoded(encoded, decoded);
    forgetOldMessages(store.db);
  }
  stopPoints.reached?.("published", store);
  return published;
}
/** Removes the completion the last run found. One that took the store has
 * removed it, and a later one is another run's. */
export function invalidateGraphCommandState(store: NumberedStore): void {
  stopPoints.reached?.("withdraw", store);
  const run = store.lastRun;
  if (run?.claimed || !hasCompletion(store)) return;
  inOneWrite(store, () => {
    withdrawCompletion(store, run?.observedCompletion);
    if (!run) return;
    run.sequence = runSequence(store);
    run.left = leftState(store);
  });
}
/** Runs several reads on one state of the graph. */
export function readCommandSnapshot<T>(store: NumberedStore, read: () => T): T {
  const letGo = holdState(store);
  try {
    return read();
  } finally {
    letGo();
  }
}
