// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { compare } from "./identity.js";
import type { CommandCheckpoint } from "./command-checkpoint.js";
import { GraphStoreConnection } from "./store-connection.js";
import {
  advanceSequence,
  indexGeneration,
  indexRunMark,
  readCompletedAnalysis,
} from "./store-run-state.js";
import { schemaCurrent } from "./store-schema.js";

/**
 * The index-run lifecycle of a graph store (C-22, C-62): a run's baseline,
 * claim and finish, and the completion records a finished run publishes or
 * a stale one invalidates.
 */
export class GraphStoreRuns extends GraphStoreConnection {
  /**
   * C-62: the check the run's first write after this call makes under the
   * write lock, before anything is published: that the walk and the files
   * the run writes are still as it captured them.
   */
  verifyIndexCapture(verify: () => boolean): void {
    if (this.indexRun.state !== "idle") this.indexRun.verify = verify;
  }
  hasRustToolchainLinks(): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM graph_links WHERE module='rust' AND
          (json_type(body, '$.data.toolchain')='object' OR
           json_type(body, '$.data.toolchainLibrary')='object') LIMIT 1`,
        )
        .get() !== undefined
    );
  }
  readCommandSnapshot<T>(read: () => T): T {
    this.db.exec("BEGIN");
    try {
      const result = read();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  graphCommandState(): unknown {
    try {
      // An index run that did not finish leaves no complete graph (C-22).
      const row = this.db
        .prepare(
          "SELECT value FROM graph_meta WHERE key='command-complete' AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')",
        )
        .get();
      return row ? JSON.parse(row.value as string) : null;
    } catch {
      return null;
    }
  }
  /** Last published Rust route, for recovery after a run invalidates completion. */
  lastRustToolchainState(): "used" | "stale" | undefined {
    const state = this.db
      .prepare(
        "SELECT value FROM graph_meta WHERE key='command-rust-toolchain'",
      )
      .get()?.value;
    return state === "used" || state === "stale" ? state : undefined;
  }
  /**
   * C-33: the completion record and the analysis completion record, read
   * in one snapshot without writing. Null when a writable connection would
   * first change the file (an older schema, or a missing table, index,
   * column or trigger) or the read fails, for example on a lock.
   */
  verifiedCommandState(): {
    state: unknown;
    analysis: ReadonlyMap<string, string>;
    analysisRecorded: boolean;
  } | null {
    try {
      this.db.exec("BEGIN");
      try {
        if (!schemaCurrent(this.db)) return null;
        return {
          state: this.graphCommandState(),
          analysis: readCompletedAnalysis(this.db),
          analysisRecorded: !!this.db
            .prepare("SELECT 1 FROM graph_meta WHERE key='analysis-complete'")
            .get(),
        };
      } finally {
        this.db.exec("COMMIT");
      }
    } catch {
      return null;
    }
  }
  invalidateGraphCommandState(): void {
    // C-62 (R3): a run that claimed removed, with its claim, the completion
    // it could have observed; a completion there now is a newer run's, and
    // stays. A run that wrote nothing removes only the completion it
    // observed in its baseline (by its sequence value), never another
    // published since (second Sol review: a run's late invalidation removed
    // a newer completion published at the same generation).
    if (this.finishedClaimed) return;
    // Nothing to remove is no write (C-6).
    if (
      !this.db
        .prepare("SELECT 1 FROM graph_meta WHERE key='command-complete'")
        .get()
    )
      return;
    this.beforeWrite();
    const entered = this.enterTurnstile();
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const sequence = this.db
          .prepare(
            "SELECT value FROM graph_meta WHERE key='completion-sequence'",
          )
          .get()?.value as string | undefined;
        if (
          this.finishedObserved === undefined ||
          (sequence ?? null) === this.finishedObserved
        ) {
          const removed = this.db
            .prepare(
              "DELETE FROM graph_meta WHERE key IN ('command-complete','completion-sequence')",
            )
            .run();
          if (Number(removed.changes)) advanceSequence(this.db);
        }
        this.db.exec("COMMIT");
      } catch (error) {
        if (this.db.isTransaction) this.db.exec("ROLLBACK");
        throw error;
      }
    } finally {
      if (entered) this.leaveTurnstile();
    }
  }
  /**
   * C-22: whether an index run began writing and did not finish. Its writes
   * may have replaced some files' records and not others.
   */
  unfinishedIndexRun(): boolean {
    return indexRunMark(this.db) !== undefined;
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
  beginIndexRun(): boolean {
    // The journal is chosen first: nothing this run does after the baseline
    // below changes the data version except its own commits (C-22).
    this.beforeWrite();
    // The baseline and the mark are one read snapshot.
    let version: number;
    let takeOver: boolean;
    let completed: ReadonlyMap<string, string>;
    let indexedBefore: boolean;
    let recorded: boolean;
    let commandState: unknown;
    let lastRustToolchain: ReturnType<GraphStoreRuns["lastRustToolchainState"]>;
    let generation: number;
    let observedCompletion: string | null;
    this.db.exec("BEGIN");
    try {
      version = this.commandDataVersion();
      generation = indexGeneration(this.db);
      takeOver = this.unfinishedIndexRun();
      completed = takeOver ? new Map() : readCompletedAnalysis(this.db);
      // The record that a run finished completely is kept across later runs,
      // also one that was taken over; a store written before it existed
      // shows a completed analysis instead.
      recorded =
        this.db
          .prepare(
            "SELECT 1 AS found FROM graph_meta WHERE key='index-completed'",
          )
          .get() !== undefined;
      indexedBefore = recorded || completed.size > 0;
      commandState = this.graphCommandState();
      lastRustToolchain = commandState
        ? undefined
        : (this.lastRustToolchainState() ??
          (this.hasRustToolchainLinks() ? "used" : undefined));
      // C-62 (R3): the sequence value of the completion this baseline saw.
      observedCompletion =
        (this.db
          .prepare(
            "SELECT value FROM graph_meta WHERE key='completion-sequence'",
          )
          .get()?.value as string | undefined) ?? null;
    } finally {
      this.db.exec("COMMIT");
    }
    this.indexRun = {
      state: "pending",
      id: randomUUID(),
      version,
      takeOver,
      completed,
      indexedBefore,
      recorded,
      interleaved: false,
      commandState,
      lastRustToolchain,
      generation,
      observedCompletion,
    };
    if (!takeOver) return false;
    this.transaction(() => {});
    return true;
  }
  claimIndexRun(): void {
    if (this.indexRun.state === "pending") this.transaction(() => {});
  }
  /**
   * C-45: the completion record as the current run's baseline snapshot read
   * it, in the same read as its data version and mark: every later write by
   * another connection is caught by the run's own ownership checks.
   * Undefined outside a run.
   */
  baselineCommandState(): unknown {
    return this.indexRun.state === "idle"
      ? undefined
      : this.indexRun.commandState;
  }
  baselineRustToolchainState() {
    return this.indexRun.state === "idle"
      ? undefined
      : this.indexRun.lastRustToolchain;
  }
  /** C-38A: whether a run finished completely before the current one began. */
  indexedBefore(): boolean {
    return this.indexRun.state !== "idle" && this.indexRun.indexedBefore;
  }
  completedAnalysis(): ReadonlyMap<string, string> {
    return this.indexRun.state === "idle" ? new Map() : this.indexRun.completed;
  }
  /** Clears the mark and records completed decisions if the run still owns the store. */
  finishIndexRun(
    incomplete = false,
    completed: ReadonlyMap<string, string> = new Map(),
  ): void {
    const run = this.indexRun;
    try {
      if (incomplete && run.state !== "idle") this.transaction(() => {});
      // A run another connection wrote into keeps its mark: the next run
      // redoes everything.
      if (!incomplete && run.state === "written")
        this.transaction(() => {
          if (run.interleaved) return;
          this.db.prepare("DELETE FROM graph_meta WHERE key='index-run'").run();
          // Written once: a later run that finds it writes nothing more.
          if (!run.recorded)
            this.db
              .prepare(
                "INSERT OR REPLACE INTO graph_meta VALUES ('index-completed','1')",
              )
              .run();
          if (completed.size)
            this.db
              .prepare(
                "INSERT INTO graph_meta VALUES ('analysis-complete',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              )
              .run(
                JSON.stringify(
                  [...completed].sort(([a], [b]) => compare(a, b)),
                ),
              );
        });
      // What the run read and wrote is current while no other connection
      // commits after the version taken under its last write lock (or at
      // its beginning if it wrote nothing); the completion checks it under
      // its own write lock.
      if (run.state !== "idle") {
        this.finishedVersion =
          incomplete || run.interleaved ? Number.NaN : run.version;
        this.finishedGeneration = run.generation;
        this.finishedWrote = run.state === "written";
        this.finishedStale = run.captureStale === true;
        this.finishedClaimed = run.state === "written";
        this.finishedObserved = run.observedCompletion;
        this.finishedClaimSequence = run.claimSequence;
      }
    } finally {
      this.indexRun = { state: "idle" };
    }
  }
  /**
   * The data version at which this connection's last finished run was
   * current. A completion record is written only while it still is (C-22).
   */
  private finishedVersion: number | undefined;
  /**
   * C-62: the run generation this connection's last finished run held. A
   * newer run has claimed the store when it differs: then this connection
   * publishes nothing, not even the interleaved mark, which would replace
   * the newer run's own.
   */
  private finishedGeneration: number | undefined;
  /**
   * C-62 (Opus review): whether this connection's last finished run wrote
   * anything. One that wrote nothing, overtaken by another run's completion
   * published after its baseline, leaves that completion as it is.
   */
  private finishedWrote = false;
  /** C-62: that run's capture no longer matched the disk: it publishes nothing. */
  private finishedStale = false;
  /** C-62 (R3): whether that run claimed the store (its claim removed the completion it saw). */
  private finishedClaimed = false;
  /** C-62 (R3): the sequence value of the completion that run's baseline saw (null: none, or one without a value). */
  private finishedObserved: string | null | undefined;
  /** C-62: the `index-sequence` value that run's claim set, if it claimed. */
  private finishedClaimSequence: number | undefined;
  private overtaken(): boolean {
    return (
      this.finishedGeneration !== undefined &&
      indexGeneration(this.db) !== this.finishedGeneration
    );
  }
  private finishedRunCurrent(): boolean {
    return (
      this.finishedVersion === undefined ||
      this.commandDataVersion() === this.finishedVersion
    );
  }
  completeGraphCommandState(state: unknown, expectedVersion?: number): boolean {
    // C-62 (manager's ruling): a run whose capture no longer matched the
    // disk wrote rows for files that have changed since: it publishes no
    // completion, and the next index repairs those files.
    if (this.finishedStale) return false;
    // An index that changed nothing writes nothing (C-6): the same record,
    // over the same data and with no run unfinished, is left as it is.
    const body = JSON.stringify(state);
    const same = this.db
      .prepare(
        "SELECT 1 FROM graph_meta WHERE key='command-complete' AND value=? AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run')",
      )
      .get(body);
    if (
      same &&
      this.finishedRunCurrent() &&
      (expectedVersion === undefined ||
        this.commandDataVersion() === expectedVersion)
    )
      return true;
    this.beforeWrite();
    let written = false;
    // The completion record is durable when this returns: its commit is
    // synced, and with it every earlier commit in the log.
    const sync = Number(
      this.db.prepare("PRAGMA synchronous").get()!.synchronous,
    );
    this.db.exec("PRAGMA synchronous=FULL");
    try {
      // Lock publication so another connection cannot commit between validation and publication.
      this.transaction(() => {
        // C-62: a newer run claimed the store since this run: it owns the
        // result and the mark, so this run publishes nothing.
        if (this.overtaken()) return;
        if (
          !this.finishedRunCurrent() ||
          (expectedVersion !== undefined &&
            this.commandDataVersion() !== expectedVersion)
        ) {
          // C-62 (Opus review): a run that wrote nothing, after whose
          // baseline another run published its completion (a completion
          // and no run's mark): the store is that run's, complete. This run
          // publishes nothing and marks nothing.
          if (
            !this.finishedWrote &&
            this.db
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
            this.finishedWrote &&
            this.finishedClaimSequence !== undefined &&
            this.db
              .prepare(
                "SELECT 1 FROM graph_meta WHERE key='command-complete' AND NOT EXISTS(SELECT 1 FROM graph_meta WHERE key='index-run') AND CAST((SELECT value FROM graph_meta WHERE key='completion-sequence') AS INTEGER) > ?",
              )
              .get(this.finishedClaimSequence)
          )
            return;
          // Another connection committed after the run's last write: what
          // is stored is no longer only the run's. Marked unfinished, in the
          // same locked transaction, so the next run redoes everything
          // (C-22).
          this.db
            .prepare(
              "INSERT INTO graph_meta VALUES ('index-run','interleaved') ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            )
            .run();
          advanceSequence(this.db);
          return;
        }
        // C-62 (R3): the completion carries the sequence value it was
        // published at; an invalidation removes only the one it observed.
        advanceSequence(this.db);
        this.db
          .prepare(
            "INSERT INTO graph_meta VALUES ('command-complete',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          )
          .run(body);
        const rust = (state as Partial<CommandCheckpoint> | null)?.toolchain
          ?.rust?.state;
        if (rust === "used" || rust === "stale")
          this.db
            .prepare(
              "INSERT INTO graph_meta VALUES ('command-rust-toolchain',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            )
            .run(rust);
        else
          this.db
            .prepare(
              "DELETE FROM graph_meta WHERE key='command-rust-toolchain'",
            )
            .run();
        this.db
          .prepare(
            "INSERT INTO graph_meta VALUES ('completion-sequence',(SELECT value FROM graph_meta WHERE key='index-sequence')) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          )
          .run();
        written = true;
      });
    } finally {
      this.db.exec(`PRAGMA synchronous=${sync}`);
    }
    return written;
  }
}
