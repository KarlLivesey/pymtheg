// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import { compare } from "./identity.js";
import { GraphIndexStale } from "./store-errors.js";
import { beginImmediate } from "../storage/write-lock.js";
import { count } from "./work.js";
import { restoreDeferred } from "./store-schema.js";

/**
 * A connection's index run (C-22): its identifier, the store's data
 * version when it began, whether it takes over a mark found then, and
 * whether its own mark is written yet.
 */
export type IndexRun =
  | { state: "idle" }
  | (RunBaseline & {
      state: "pending" | "written";
      id: string;
      /** The data version after its last commit (or at its beginning). */
      version: number;
      /** Another connection committed between two of its commits. */
      interleaved: boolean;
      /**
       * C-62: the run generation, as its baseline read it and, once it
       * has claimed the store, as its claim set it.
       */
      generation: number;
      /**
       * C-62: checks, under the write lock of the run's first write after
       * it is set, that what the run captured is still what is on disk.
       */
      verify?: (() => boolean) | undefined;
      /**
       * C-62 (Sol review): what the run's claim replaced, kept until its
       * capture check passes, and the data version after the claim's
       * commit. A refused check restores it, if nothing else committed.
       */
      claimed?: { protected: boolean } | undefined;
      /** C-62: the `index-sequence` value its claim set. */
      claimSequence?: number | undefined;
      /** Its claim dropped the links' indexes, and they are not built yet. */
      linkIndexesDeferred?: boolean;
      /** Its claim dropped the full source and target indexes, and they are
       * not built yet (store-link-ends.ts). */
      endIndexesDeferred?: boolean;
      /** Its claim dropped the deferred triggers, until it finishes. */
      triggersDeferred?: boolean;
      /**
       * C-62 (manager's ruling): the capture check failed on a store that
       * had no completion before the claim: the run writes its rows, as
       * main did, and publishes no completion.
       */
      captureStale?: boolean;
    });
/** What a run finds in the store as it begins, read in one snapshot. */
export interface RunBaseline {
  /** The mark of a run that did not finish, or is still running. */
  takeOver: boolean;
  completed: ReadonlyMap<string, string>;
  /** A run finished completely before this one began (C-38A). */
  indexedBefore: boolean;
  /** The completion record (C-45). */
  commandState: unknown;
  lastRustToolchain: "used" | "stale" | undefined;
  /** C-62 (R3): the completion's sequence value. */
  observedCompletion: string | null;
}

/** The identifier of the index run that marked the store, if one did. */
export function indexRunMark(db: DatabaseSync): string | undefined {
  return db.prepare("SELECT value FROM graph_meta WHERE key='index-run'").get()
    ?.value as string | undefined;
}

/**
 * C-62 (R1): one sequence, advanced by every commit that changes
 * ownership state (a claim, a release, a publication, an invalidation)
 * and never set back.
 */
export function advanceSequence(db: DatabaseSync): void {
  db.prepare(
    "INSERT INTO graph_meta VALUES ('index-sequence','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1",
  ).run();
}

/** C-62: the number of index runs that have claimed this store. */
export function indexGeneration(db: DatabaseSync): number {
  const value = db
    .prepare("SELECT value FROM graph_meta WHERE key='index-generation'")
    .get()?.value;
  return value === undefined ? 0 : Number(value);
}

/**
 * Marks the store as this run's, in a transaction the caller holds: a new
 * generation (C-62), without the completion published before, if there was
 * one, which it says.
 */
export function markRun(db: DatabaseSync, run: string): boolean {
  db.prepare("INSERT OR REPLACE INTO graph_meta VALUES ('index-run',?)").run(
    run,
  );
  db.prepare(
    "INSERT INTO graph_meta VALUES ('index-generation','1') ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1",
  ).run();
  advanceSequence(db);
  return removeCompletion(db);
}
/** Removes the published completion, and says whether there was one. */
export function removeCompletion(db: DatabaseSync): boolean {
  db.prepare("DELETE FROM graph_meta WHERE key='completion-sequence'").run();
  return !!db
    .prepare("DELETE FROM graph_meta WHERE key='command-complete'")
    .run().changes;
}
/** Ends a run that wrote all it had to: its mark goes, and what each module's
 * analysis was completed with is recorded (`readCompletedAnalysis`). */
export function recordFinish(
  db: DatabaseSync,
  completed: ReadonlyMap<string, string>,
): void {
  db.prepare("DELETE FROM graph_meta WHERE key='index-run'").run();
  // Written once: a later run that finds it writes nothing more.
  db.prepare(
    "INSERT OR IGNORE INTO graph_meta VALUES ('index-completed','1')",
  ).run();
  if (completed.size)
    db.prepare(
      "INSERT OR REPLACE INTO graph_meta VALUES ('analysis-complete',?)",
    ).run(JSON.stringify([...completed].sort(([a], [b]) => compare(a, b))));
}

/**
 * C-62: runs the current run's capture check once, under the write lock.
 * A capture that no longer matches the disk is not published: the
 * transaction rolls back and the run writes nothing more.
 */
export function verifyCapture(run: IndexRun): void {
  if (run.state === "idle" || !run.verify) return;
  const verify = run.verify;
  run.verify = undefined;
  if (!verify()) throw new GraphIndexStale();
}

/**
 * C-62 (Sol review): the capture check of a run that has just claimed,
 * under the write lock of the transaction that would hold its first
 * rows. A refusal fails that transaction, which releases the claim
 * (`releaseClaim`).
 */
export function checkClaimedCapture(run: IndexRun): void {
  if (run.state === "idle" || !run.claimed || !run.verify) return;
  const verify = run.verify;
  run.verify = undefined;
  if (verify()) return;
  // C-62 (manager's ruling, R5): the check protects a published
  // completion, read in the claim's own transaction. Without one (a first
  // index, a store already incomplete, a crashed claimer's) there is
  // nothing to protect: the run writes its rows and ends incomplete, and
  // the next index repairs the changed files. With one, it refuses and
  // releases its claim.
  if (!run.claimed.protected) {
    run.captureStale = true;
    count("index.staleCapturesKept");
    return;
  }
  throw new GraphIndexStale();
}

/**
 * C-62: a run whose claim committed and whose first graph rows did not
 * (its capture check refused, or its first write or batch failed)
 * releases the claim, in a transaction of its own right after the
 * failure's rollback, if the mark is still its own (read in that same
 * transaction, R2): the mark is removed and the sequence advances. Nothing
 * is restored (R1): the claim's removal of the completion stands, the
 * rows the run never wrote are as they were, and the store reports
 * incomplete until the next index, which repairs it incrementally (no
 * mark to take over). If another run took the mark over, nothing is done.
 */
export function releaseClaim(db: DatabaseSync, run: IndexRun): void {
  if (run.state === "idle" || !run.claimed) return;
  run.claimed = undefined;
  try {
    beginImmediate(db);
    if (indexRunMark(db) === run.id) {
      restoreDeferred(db);
      db.prepare("DELETE FROM graph_meta WHERE key='index-run'").run();
      advanceSequence(db);
      db.exec("COMMIT");
      count("index.claimsReleased");
      run.state = "pending";
    } else db.exec("ROLLBACK");
  } catch {
    if (db.isTransaction)
      try {
        db.exec("ROLLBACK");
      } catch {
        // The original failure is reported.
      }
  }
}

/** The analysis completion record: each module's completed decision. */
export function readCompletedAnalysis(
  db: DatabaseSync,
): ReadonlyMap<string, string> {
  const row = db
    .prepare("SELECT value FROM graph_meta WHERE key='analysis-complete'")
    .get();
  if (typeof row?.value === "string") {
    try {
      const entries: unknown = JSON.parse(row.value);
      if (
        Array.isArray(entries) &&
        entries.every(
          (entry) =>
            Array.isArray(entry) &&
            entry.length === 2 &&
            entry.every((part) => typeof part === "string"),
        )
      )
        return new Map<string, string>(entries);
    } catch {
      // A malformed receipt cannot prove reuse.
    }
  }
  return new Map();
}
