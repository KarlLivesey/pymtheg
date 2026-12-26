// SPDX-License-Identifier: MIT
// Durable verification history: every check, simulation and verification run
// of an MCP connection is one row of `.pymtheg/shared/verification.sqlite`, so a run
// stays readable by its ID after the connection's in-memory window has moved
// on, and across connections. Only an initialised project keeps it (a check
// never creates `.pymtheg`). Rows are read one at a time; the typed model is
// not stored, and is derived again from the run's own sources when asked.
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { json } from "../shared/identity.js";
import { openDatabase, storagePath } from "./local.js";
import { rolledBack } from "./write-lock.js";

/** The newest runs kept; older rows are removed as new ones are written. */
export const historyLimit = 1000;

/** What the history needs to know of a run; the rest is kept as it is. */
export interface KeptRun {
  id: string;
  /** The design it checked. */
  file: string;
  report?: { snapshot?: { files?: readonly { file: string }[] } };
  /** Its typed model, which is not kept. */
  ir?: unknown;
}

/** The history of one project: its connections, opened at first use. */
export interface RunHistory {
  root: string;
  /** The writing connection, which also creates the table. */
  db: DatabaseSync | null;
  /** A read-only connection, until this process writes. */
  reader: DatabaseSync | null;
  /** Why the last write was not kept, if it was not. */
  error: string | null;
}

export const runHistory = (root: string): RunHistory => ({
  root,
  db: null,
  reader: null,
  error: null,
});

function connection(history: RunHistory) {
  if (history.db) return history.db;
  if (!existsSync(storagePath(history.root, "marker"))) return null;
  const db = openDatabase(storagePath(history.root, "verification", true));
  db.exec(
    "CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, body TEXT NOT NULL)",
  );
  history.db = db;
  return db;
}

/** A connection for reading, never creating anything: none while the
 * project keeps no history yet (no file, or no table in it). */
function readable(history: RunHistory) {
  let db = history.db ?? history.reader;
  if (!db) {
    if (!existsSync(storagePath(history.root, "marker"))) return null;
    const file = storagePath(history.root, "verification");
    if (!existsSync(file)) return null;
    db = history.reader = openDatabase(file, { readOnly: true });
  }
  const table = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'runs'",
    )
    .get();
  return table ? db : null;
}

/** Keeps a finished run (its report, inputs and settings; not its typed
 * model). A run that cannot be kept stays readable on this connection. */
export function saveRun(history: RunHistory, run: KeptRun): void {
  try {
    const db = connection(history);
    if (!db) return;
    const { ir: _ir, ...kept } = run;
    void _ir;
    db.exec("BEGIN IMMEDIATE");
    try {
      const next = Number(
        (
          db
            .prepare("SELECT coalesce(max(sequence), 0) + 1 AS next FROM runs")
            .get() as { next: number }
        ).next,
      );
      db.prepare("DELETE FROM runs WHERE id = ?").run(run.id);
      db.prepare("INSERT INTO runs(id, sequence, body) VALUES (?, ?, ?)").run(
        run.id,
        next,
        json(kept),
      );
      db.prepare("DELETE FROM runs WHERE sequence <= ?").run(
        next - historyLimit,
      );
      db.exec("COMMIT");
    } catch (error) {
      throw rolledBack(db, error);
    }
    history.error = null;
  } catch (error) {
    history.error = `Run history not kept: ${String(error)}`;
  }
}

/** A kept run by its ID, as its writer saved it, without its typed model;
 * undefined if none. */
export function loadRun<Run extends KeptRun>(
  history: RunHistory,
  id: string,
): (Run & { ir: null }) | undefined {
  const db = readable(history);
  const row = db?.prepare("SELECT body FROM runs WHERE id = ?").get(id) as
    | { body: string }
    | undefined;
  return row ? { ...(JSON.parse(row.body) as Run), ir: null } : undefined;
}

/** The newest kept run IDs, oldest first, and how many are kept. */
export function recentRuns(
  history: RunHistory,
  limit: number,
): { ids: string[]; total: number } | null {
  const db = readable(history);
  if (!db) return null;
  const ids = (
    db
      .prepare("SELECT id FROM runs ORDER BY sequence DESC LIMIT ?")
      .all(limit) as { id: string }[]
  )
    .map((row) => row.id)
    .reverse();
  const { total } = db.prepare("SELECT count(*) AS total FROM runs").get() as {
    total: number;
  };
  return { ids, total: Number(total) };
}

/** Stands for the project root inside a shared run. */
const rootMarker = "@pymtheg-project-root@";
const inJson = (text: string) => JSON.stringify(text).slice(1, -1);

/**
 * The kept runs, oldest first, for a shared history archive: the project
 * root inside each is written as a marker. A run whose input files
 * `isPrivate` says come from a private source is left out unless
 * `includePrivate`; one that would still hold a path of this machine
 * (`home`) is left out. Both are counted.
 */
export function exportRuns(
  root: string,
  options: {
    isPrivate: (file: string) => boolean;
    includePrivate: boolean;
    home: string;
  },
) {
  const history = runHistory(root);
  try {
    const db = readable(history);
    const rows = (db
      ?.prepare("SELECT id, body FROM runs ORDER BY sequence")
      .all() ?? []) as { id: string; body: string }[];
    const runs: { id: string; body: string }[] = [];
    let omittedPrivate = 0,
      omittedLocal = 0;
    for (const row of rows) {
      const run = JSON.parse(row.body) as KeptRun;
      const inputs = [
        run.file,
        ...(run.report?.snapshot?.files ?? []).map((f) => f.file),
      ];
      if (!options.includePrivate && inputs.some(options.isPrivate)) {
        omittedPrivate++;
        continue;
      }
      const body = row.body.split(inJson(root)).join(rootMarker);
      if (body.includes(inJson(options.home))) {
        omittedLocal++;
        continue;
      }
      runs.push({ id: row.id, body });
    }
    return { runs, omittedPrivate, omittedLocal };
  } finally {
    closeHistory(history);
  }
}

/** Adds the shared runs this project lacks, after its own, oldest first,
 * the marker written as this project's root; a run it has is kept. */
export function importRuns(
  root: string,
  runs: readonly { id: string; body: string }[],
): { added: number; existing: number } {
  if (!runs.length) return { added: 0, existing: 0 };
  const history = runHistory(root);
  try {
    const db = connection(history);
    if (!db) return { added: 0, existing: runs.length };
    let added = 0;
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const run of runs) {
        if (db.prepare("SELECT 1 FROM runs WHERE id = ?").get(run.id)) continue;
        const body = run.body.split(rootMarker).join(inJson(root));
        if ((JSON.parse(body) as KeptRun).id !== run.id)
          throw Error("A shared run's body does not match its ID");
        const { next } = db
          .prepare("SELECT coalesce(max(sequence), 0) + 1 AS next FROM runs")
          .get() as { next: number };
        db.prepare("INSERT INTO runs(id, sequence, body) VALUES (?, ?, ?)").run(
          run.id,
          Number(next),
          body,
        );
        added++;
      }
      const { last } = db
        .prepare("SELECT coalesce(max(sequence), 0) AS last FROM runs")
        .get() as { last: number };
      db.prepare("DELETE FROM runs WHERE sequence <= ?").run(
        Number(last) - historyLimit,
      );
      db.exec("COMMIT");
    } catch (error) {
      throw rolledBack(db, error);
    }
    return { added, existing: runs.length - added };
  } finally {
    closeHistory(history);
  }
}

export function closeHistory(history: RunHistory): void {
  history.db?.close();
  history.reader?.close();
  history.db = history.reader = null;
}
