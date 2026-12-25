// SPDX-License-Identifier: MIT
import { refreshRollup } from "./store-rollup.js";
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CommandCheckpoint } from "./command-checkpoint.js";
import {
  beforeWrite,
  enterTurnstile,
  indexRevision,
  leaveTurnstile,
  type SqliteGraphStore,
} from "./store-connection.js";
import { storeHooks } from "./store-hooks.js";
import { beginImmediate, rolledBack } from "../storage/write-lock.js";
import {
  advanceSequence,
  indexGeneration,
  indexRunMark,
  readCompletedAnalysis,
  recordFinish,
  removeCompletion,
  type RunBaseline,
} from "./store-run-state.js";
import {
  restoreDeferred,
  restoreEndIndexes,
  restoreLinkIndexes,
} from "./store-schema.js";
import { deepFreeze } from "./kept-input.js";
import {
  decodeRecord,
  encodeRecord,
  encodeRecordFrom,
  headerFields,
  readRecord,
  writeRows,
  type EncodedRecord,
  type HeldRecord,
} from "./store-command-record.js";
import { checkReuse } from "./command-fingerprint.js";

// The index-run lifecycle of a graph store (C-22, C-62): a run's baseline,
// claim and finish, and the completion records a finished run publishes or
// a stale one invalidates. What takes a `Records` or a `RunOwner` serves a
// store of either layout.
type Records = { readonly db: DatabaseSync };
interface RunOwner {
  readonly indexRun:
    | { state: "idle" }
    | ({ state: "pending" | "written" } & RunBaseline);
}

/**
 * C-62: the check the run's first write after this call makes under the
 * write lock, before anything is published: that the walk and the files
 * the run writes are still as it captured them.
 */
export function verifyIndexCapture(
  store: SqliteGraphStore,
  verify: () => boolean,
): void {
  storeHooks.verifyIndexCapture(store, verify);
}
export function verifyIndexCaptureUnhooked(
  store: SqliteGraphStore,
  verify: () => boolean,
): void {
  if (store.indexRun.state !== "idle") store.indexRun.verify = verify;
}
export function hasRustToolchainLinks(store: SqliteGraphStore): boolean {
  return (
    store.db
      .prepare(
        `SELECT 1 FROM graph_links WHERE module='rust' AND
        (json_type(body, '$.data.toolchain')='object' OR
         json_type(body, '$.data.toolchainLibrary')='object') LIMIT 1`,
      )
      .get() !== undefined
  );
}
export function readCommandSnapshot<T>(
  store: SqliteGraphStore,
  read: () => T,
): T {
  store.db.exec("BEGIN");
  try {
    const result = read();
    store.db.exec("COMMIT");
    return result;
  } catch (error) {
    throw rolledBack(store.db, error);
  }
}
/**
 * The published completion record as it is stored, or null while there is
 * none (an unfinished run, or any graph write since: the store's triggers
 * remove it). Equal values mean the same indexed graph, so a long-lived
 * reader may keep answers derived from it under this key.
 */
export function publishedCompletion(store: Records): string | null {
  try {
    const row = store.db
      .prepare(
        "SELECT (SELECT value FROM graph_meta WHERE key='command-complete') || '|' || coalesce((SELECT value FROM graph_meta WHERE key='completion-sequence'),'') AS value WHERE EXISTS(SELECT 1 FROM graph_meta WHERE key='command-complete') AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')",
      )
      .get();
    return row ? String(row.value) : null;
  } catch {
    return null;
  }
}
/**
 * The sequence the published completion record carries, or null when there
 * is none. Each publication advances it (C-62) and any graph write removes
 * the record, so an equal value means the same stored record: a cheap key
 * for one parsed earlier.
 */
export function completionSequence(store: Records): string | null {
  try {
    const row = store.db
      .prepare(
        "SELECT (SELECT value FROM graph_meta WHERE key='completion-sequence') AS sequence WHERE EXISTS(SELECT 1 FROM graph_meta WHERE key='command-complete') AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')",
      )
      .get();
    return row?.sequence == null ? null : String(row.sequence);
  } catch {
    return null;
  }
}
/**
 * The last completion record decoded, by its stored header text (which
 * carries the fingerprint of its rows): a record read again by the same
 * sync (before its run, in its baseline) is decoded once. A record this
 * process publishes is decoded when it is written
 * (`completeGraphCommandState`): a decoded copy of its texts, never the
 * value it was written from, which its caller still holds. It is shared by
 * every reader and is the base the next fingerprint trusts (rows equal to
 * its rows keep their hashes), so it is deep-frozen when decoded: a reader
 * cannot change it (about 10 ms for a record of 100k rows).
 */
let decodedState:
  | { text: string; state: unknown; encoded?: EncodedRecord }
  | undefined;
const rowsQuery = "SELECT value FROM graph_meta WHERE key='command-rows'";
const headerQuery =
  "SELECT value FROM graph_meta WHERE key='command-complete' AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')";
export function graphCommandState(store: Records): unknown {
  try {
    // The header and its rows, in one snapshot.
    const own = !store.db.isTransaction;
    if (own) store.db.exec("BEGIN");
    try {
      // An index run that did not finish leaves no complete graph (C-22).
      const row = store.db.prepare(headerQuery).get();
      if (!row) return null;
      const text = row.value as string;
      // Rows pair only with the header they were written with: one another
      // build published over them (another schema's header) is no record here.
      if (store.db.prepare(rowsQuery).get()?.value !== text) return null;
      if (decodedState?.text !== text)
        decodedState = {
          text,
          state: deepFreeze(readRecord(store.db, text)),
        };
      return decodedState.state;
    } finally {
      if (own) store.db.exec("COMMIT");
    }
  } catch {
    return null;
  }
}
/** The toolchain part of the completion record, without the record's rows:
 * what a process that keeps nothing of the graph can ask now and then. */
export function publishedToolchain(store: Records): unknown {
  try {
    const row = store.db.prepare(headerQuery).get();
    return row ? headerFields(String(row.value)).toolchain : undefined;
  } catch {
    return undefined;
  }
}
/** Last published Rust route, for recovery after a run invalidates completion. */
export function lastRustToolchainState(
  store: Records,
): "used" | "stale" | undefined {
  const state = store.db
    .prepare("SELECT value FROM graph_meta WHERE key='command-rust-toolchain'")
    .get()?.value;
  return state === "used" || state === "stale" ? state : undefined;
}
/**
 * C-33: the completion record and the analysis completion record, read
 * in one snapshot without writing. Null when the read fails, for example on
 * a lock.
 */
export function verifiedCommandState(store: Records): {
  state: unknown;
  revision: number;
  analysis: ReadonlyMap<string, string>;
  analysisRecorded: boolean;
} | null {
  try {
    store.db.exec("BEGIN");
    try {
      return {
        state: graphCommandState(store),
        revision: indexRevision(store),
        analysis: readCompletedAnalysis(store.db),
        analysisRecorded: !!store.db
          .prepare("SELECT 1 FROM graph_meta WHERE key='analysis-complete'")
          .get(),
      };
    } finally {
      store.db.exec("COMMIT");
    }
  } catch {
    return null;
  }
}
export function invalidateGraphCommandState(store: SqliteGraphStore): void {
  storeHooks.invalidateGraphCommandState(store);
}
export function invalidateGraphCommandStateUnhooked(
  store: SqliteGraphStore,
): void {
  // C-62 (R3): a run that claimed removed, with its claim, the completion
  // it could have observed; a completion there now is a newer run's, and
  // stays. A run that wrote nothing removes only the completion it
  // observed in its baseline (by its sequence value), never another
  // published since (second Sol review: a run's late invalidation removed
  // a newer completion published at the same generation).
  if (store.finishedClaimed) return;
  // Nothing to remove is no write (C-6).
  if (!hasCompletion(store)) return;
  beforeWrite(store);
  const entered = enterTurnstile(store);
  try {
    beginImmediate(store.db);
    try {
      withdrawCompletion(store, store.finishedObserved);
      store.db.exec("COMMIT");
    } catch (error) {
      throw rolledBack(store.db, error);
    }
  } finally {
    if (entered) leaveTurnstile(store);
  }
}
export const hasCompletion = ({ db }: Records): boolean =>
  !!db.prepare("SELECT 1 FROM graph_meta WHERE key='command-complete'").get();
/** Removes the completion if it is the one `observed` (undefined: any), in a
 * transaction the caller holds. */
export function withdrawCompletion(
  store: Records,
  observed: string | null | undefined,
): void {
  if (observed !== undefined && publishedAt(store) !== observed) return;
  if (removeCompletion(store.db)) advanceSequence(store.db);
}
/** The sequence value of the stored completion, null for none. */
const publishedAt = ({ db }: Records): string | null =>
  (db
    .prepare("SELECT value FROM graph_meta WHERE key='completion-sequence'")
    .get()?.value as string | undefined) ?? null;
/**
 * C-22: whether an index run began writing and did not finish. Its writes
 * may have replaced some files' records and not others.
 */
export function unfinishedIndexRun(store: Records): boolean {
  return indexRunMark(store.db) !== undefined;
}
/** What a run that begins finds, in a snapshot the caller holds. */
export function readBaseline(
  store: Records,
  hasToolchainLinks: () => boolean,
): RunBaseline {
  const takeOver = unfinishedIndexRun(store);
  const completed = takeOver
    ? new Map<string, string>()
    : readCompletedAnalysis(store.db);
  const commandState = graphCommandState(store);
  return {
    takeOver,
    completed,
    // The record that a run finished completely is kept across later runs,
    // also one that was taken over; a store written before it existed
    // shows a completed analysis instead.
    indexedBefore:
      completed.size > 0 ||
      !!store.db
        .prepare("SELECT 1 FROM graph_meta WHERE key='index-completed'")
        .get(),
    commandState,
    lastRustToolchain: commandState
      ? undefined
      : (lastRustToolchainState(store) ??
        (hasToolchainLinks() ? "used" : undefined)),
    observedCompletion: publishedAt(store),
  };
}
/**
 * Begins an index run with its own identifier. Its mark is written by its
 * claim, a commit of its own just before its first rows, with a new
 * generation and the completion records' removal (C-62), so a run that
 * writes nothing leaves the file as it was, and any write of the run that
 * survives a crash has the mark with it. A mark already there
 * belongs to a run that did not finish or is still running: this run
 * takes it over at once (that run then writes nothing more) and returns
 * true, and must treat everything as changed.
 */
export function beginIndexRun(store: SqliteGraphStore): boolean {
  return storeHooks.beginIndexRun(store);
}
export function beginIndexRunUnhooked(store: SqliteGraphStore): boolean {
  // The journal is chosen first: nothing this run does after the baseline
  // below changes the data version except its own commits (C-22).
  beforeWrite(store);
  // The baseline and the mark are one read snapshot.
  let version: number;
  let generation: number;
  let baseline: RunBaseline;
  store.db.exec("BEGIN");
  try {
    version = storeHooks.commandDataVersion(store);
    generation = indexGeneration(store.db);
    baseline = readBaseline(store, () => hasRustToolchainLinks(store));
  } finally {
    store.db.exec("COMMIT");
  }
  const { takeOver } = baseline;
  store.indexRun = {
    ...baseline,
    state: "pending",
    id: randomUUID(),
    version,
    interleaved: false,
    generation,
  };
  if (!takeOver) return false;
  storeHooks.transaction(store, () => {});
  return true;
}
export function claimIndexRun(store: SqliteGraphStore): void {
  if (store.indexRun.state === "pending")
    storeHooks.transaction(store, () => {});
}
/** Builds the links' indexes if this run's claim dropped them. */
export function buildLinkIndexes(store: SqliteGraphStore): void {
  const run = store.indexRun;
  if (run.state !== "written" || !run.linkIndexesDeferred) return;
  storeHooks.transaction(store, () => restoreLinkIndexes(store.db));
  run.linkIndexesDeferred = false;
}
/**
 * Builds the links' full source and target indexes, inside a write, if this
 * run's claim dropped them: SQLite finds the links of a deleted symbol
 * through them, and would read every link for each without.
 */
export function buildEndIndexes(store: SqliteGraphStore): void {
  const run = store.indexRun;
  if (run.state !== "written" || !run.endIndexesDeferred) return;
  restoreEndIndexes(store.db);
  run.endIndexesDeferred = false;
}
/**
 * C-45: the completion record as the current run's baseline snapshot read
 * it, in the same read as its data version and mark: every later write by
 * another connection is caught by the run's own ownership checks.
 * Undefined outside a run.
 */
export function baselineCommandState(store: RunOwner): unknown {
  return store.indexRun.state === "idle"
    ? undefined
    : store.indexRun.commandState;
}
/**
 * The sequence value of the completion the current run's baseline saw, in
 * the same snapshot as `baselineCommandState`; null for none. Undefined
 * outside a run.
 */
export function baselineCompletionSequence(
  store: RunOwner,
): string | null | undefined {
  return store.indexRun.state === "idle"
    ? undefined
    : store.indexRun.observedCompletion;
}
/**
 * The sequence value of the completion the last `completeGraphCommandState`
 * published or found standing, read in the same statement or transaction.
 */
export function publishedCompletionSequence(
  store: Pick<SqliteGraphStore, "publishedSequence">,
): string | undefined {
  return store.publishedSequence;
}
export function baselineRustToolchainState(store: RunOwner) {
  return store.indexRun.state === "idle"
    ? undefined
    : store.indexRun.lastRustToolchain;
}
/** C-38A: whether a run finished completely before the current one began. */
export function indexedBefore(store: RunOwner): boolean {
  return store.indexRun.state !== "idle" && store.indexRun.indexedBefore;
}
export function completedAnalysis(
  store: SqliteGraphStore,
): ReadonlyMap<string, string> {
  return storeHooks.completedAnalysis(store);
}
export function completedAnalysisUnhooked(
  store: RunOwner,
): ReadonlyMap<string, string> {
  return store.indexRun.state === "idle" ? new Map() : store.indexRun.completed;
}
/** Clears the mark and records completed decisions if the run still owns the store. */
export function finishIndexRun(
  store: SqliteGraphStore,
  incomplete = false,
  completed: ReadonlyMap<string, string> = new Map(),
): void {
  storeHooks.finishIndexRun(store, incomplete, completed);
}
export function finishIndexRunUnhooked(
  store: SqliteGraphStore,
  incomplete = false,
  completed: ReadonlyMap<string, string> = new Map(),
): void {
  const run = store.indexRun;
  try {
    if (incomplete && run.state !== "idle")
      storeHooks.transaction(store, () => {});
    // A run another connection wrote into keeps its mark: the next run
    // redoes everything.
    if (!incomplete && run.state === "written")
      storeHooks.transaction(store, () => {
        if (run.interleaved) return;
        // Before the mark goes and any completion is recorded.
        restoreDeferred(store.db);
        recordFinish(store.db, completed);
        // The files this run changed, rolled up with the run's last write.
        refreshRollup(store.db);
      });

    // What the run read and wrote is current while no other connection
    // commits after the version taken under its last write lock (or at
    // its beginning if it wrote nothing); the completion checks it under
    // its own write lock.
    if (run.state !== "idle") {
      store.finishedVersion =
        incomplete || run.interleaved ? Number.NaN : run.version;
      store.finishedGeneration = run.generation;
      store.finishedWrote = run.state === "written";
      store.finishedStale = run.captureStale === true;
      store.finishedClaimed = run.state === "written";
      store.finishedObserved = run.observedCompletion;
      store.finishedClaimSequence = run.claimSequence;
    }
  } finally {
    store.indexRun = { state: "idle" };
  }
}
function overtaken(store: SqliteGraphStore): boolean {
  return (
    store.finishedGeneration !== undefined &&
    indexGeneration(store.db) !== store.finishedGeneration
  );
}
function finishedRunCurrent(store: SqliteGraphStore): boolean {
  return (
    store.finishedVersion === undefined ||
    storeHooks.commandDataVersion(store) === store.finishedVersion
  );
}
export function completeGraphCommandState(
  store: SqliteGraphStore,
  state: unknown,
  expectedVersion?: number,
): boolean {
  return storeHooks.completeGraphCommandState(store, state, expectedVersion);
}
export function completeGraphCommandStateUnhooked(
  store: SqliteGraphStore,
  state: unknown,
  expectedVersion?: number,
): boolean {
  // C-62 (manager's ruling): a run whose capture no longer matched the
  // disk wrote rows for files that have changed since: it publishes no
  // completion, and the next index repairs those files.
  store.publishedSequence = undefined;
  if (store.finishedStale) return false;
  // An index that changed nothing writes nothing (C-6): the same record,
  // over the same data and with no run unfinished, is left as it is.
  // The header carries the fingerprint of every row, and is written with
  // them: the same header text is the same record.
  const { encoded, decoded } = encodeCompletion(store, state);
  const same = standingCompletion(store, encoded);
  if (
    same &&
    finishedRunCurrent(store) &&
    (expectedVersion === undefined ||
      storeHooks.commandDataVersion(store) === expectedVersion)
  ) {
    store.publishedSequence = same.sequence;
    keepDecoded(encoded, decoded);
    return true;
  }
  beforeWrite(store);
  let written = false;
  synced(store, () => {
    // Lock publication so another connection cannot commit between validation and publication.
    storeHooks.transaction(store, () => {
      // C-62: a newer run claimed the store since this run: it owns the
      // result and the mark, so this run publishes nothing.
      if (overtaken(store)) return;
      if (
        !finishedRunCurrent(store) ||
        (expectedVersion !== undefined &&
          storeHooks.commandDataVersion(store) !== expectedVersion)
      ) {
        // C-62 (Opus review): a run that wrote nothing, after whose
        // baseline another run published its completion (a completion
        // and no run's mark): the store is that run's, complete. This run
        // publishes nothing and marks nothing.
        if (
          !store.finishedWrote &&
          store.db
            .prepare(
              "SELECT 1 FROM graph_meta WHERE key='command-complete' AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')",
            )
            .get()
        )
          return;
        // C-62 (Sol review of 6495244b): a run that wrote and finished,
        // after which another run, claiming nothing (so at this run's
        // generation, checked above), verified the store and published
        // its completion. The claim removed every older completion and
        // each graph write removes one (the invalidation trigger), so that
        // completion, published after this run's claim, describes this
        // run's rows with nothing written since. It stays; this run
        // publishes nothing and marks nothing. A real foreign write after
        // it would have removed it, and the run then marks interleaved.
        if (
          store.finishedWrote &&
          store.finishedClaimSequence !== undefined &&
          store.db
            .prepare(
              "SELECT 1 FROM graph_meta WHERE key='command-complete' AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run') AND CAST((SELECT value FROM graph_meta WHERE key='completion-sequence') AS INTEGER) > ?",
            )
            .get(store.finishedClaimSequence)
        )
          return;
        // Another connection committed after the run's last write: what
        // is stored is no longer only the run's. Marked unfinished, in the
        // same locked transaction, so the next run redoes everything
        // (C-22).
        store.db
          .prepare(
            "INSERT INTO graph_meta VALUES ('index-run','interleaved') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          )
          .run();
        advanceSequence(store.db);
        return;
      }
      store.publishedSequence = writeCompletion(store, encoded, state);
      written = true;
    });
  });
  if (written) keepDecoded(encoded, decoded);
  return written;
}
/** The texts of a completion record, and the record a later read decodes:
 * what this process holds of the one before is taken over. */
export function encodeCompletion(store: Records, state: unknown) {
  const { encoded, decoded } = encodeRecordFrom(state, heldRecord(store));
  if (checkReuse()) {
    const full = encodeRecord(state);
    if (
      JSON.stringify(full) !== JSON.stringify(encoded) ||
      JSON.stringify(decodeRecord(full)) !== JSON.stringify(decoded)
    )
      throw Error(
        "Completion rows taken from the held record differ from a full encoding",
      );
  }
  return { encoded, decoded };
}
/** The published completion, if it is this record and no run is unfinished:
 * the header carries the fingerprint of every row, and is written with them. */
export function standingCompletion(
  { db }: Records,
  { header }: EncodedRecord,
): { sequence: string | undefined } | undefined {
  const row = db
    .prepare(
      "SELECT (SELECT value FROM graph_meta WHERE key='completion-sequence') AS sequence FROM graph_meta WHERE key='command-complete' AND value=? AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')",
    )
    .get(header);
  return row && { sequence: (row.sequence as string | null) ?? undefined };
}
/** Runs a write whose commit is synced when this returns, and with it every
 * earlier commit in the log. */
export function synced({ db }: Records, write: () => void): void {
  const sync = Number(db.prepare("PRAGMA synchronous").get()!.synchronous);
  db.exec("PRAGMA synchronous=FULL");
  try {
    write();
  } finally {
    db.exec(`PRAGMA synchronous=${sync}`);
  }
}
/** Publishes a completion record, in a transaction the caller holds, and
 * gives the sequence value it carries (C-62, R3): an invalidation removes
 * only the one it observed. */
export function writeCompletion(
  store: Records,
  encoded: EncodedRecord,
  state: unknown,
): string {
  const { db } = store;
  advanceSequence(db);
  writeRows(db, encoded, storedRows(store));
  const put = db.prepare("INSERT OR REPLACE INTO graph_meta VALUES (?,?)");
  put.run("command-rows", encoded.header);
  put.run("command-complete", encoded.header);
  const rust = (state as Partial<CommandCheckpoint> | null)?.toolchain?.rust
    ?.state;
  if (rust === "used" || rust === "stale")
    put.run("command-rust-toolchain", rust);
  else
    db.prepare(
      "DELETE FROM graph_meta WHERE key='command-rust-toolchain'",
    ).run();
  const sequence = String(indexRevision(store));
  put.run("completion-sequence", sequence);
  return sequence;
}
/**
 * The stored rows as this process last wrote or read them, when they are
 * still what is stored (`command-rows` names their header), else
 * undefined. A record read back is encoded again: every row text was made
 * by JSON.stringify, which encodes its own decode to the same text.
 */
function storedRows(store: Records): EncodedRecord | undefined {
  const rowsOf = store.db.prepare(rowsQuery).get()?.value;
  if (rowsOf === undefined || rowsOf !== decodedState?.text) return undefined;
  try {
    return decodedState.encoded ?? encodeRecord(decodedState.state);
  } catch {
    return undefined;
  }
}
/**
 * The record this process holds, with its row texts, as the base a new
 * record's equal rows are taken from: when its texts are at hand, or are
 * the stored rows (which a write then compares with them anyway).
 */
function heldRecord(store: Records): HeldRecord | undefined {
  if (!decodedState) return undefined;
  if (!decodedState.encoded) {
    if (store.db.prepare(rowsQuery).get()?.value !== decodedState.text)
      return undefined;
    try {
      decodedState.encoded = encodeRecord(decodedState.state);
    } catch {
      return undefined;
    }
  }
  return { encoded: decodedState.encoded, state: decodedState.state };
}
/** Keeps the texts this process stored and their decoded record, for the reads that follow. */
export function keepDecoded(encoded: EncodedRecord, decoded: unknown): void {
  if (decodedState?.text !== encoded.header)
    decodedState = {
      text: encoded.header,
      encoded,
      state: deepFreeze(decoded),
    };
}
