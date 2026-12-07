// SPDX-License-Identifier: MIT
// Durable verification history: every MCP check, simulation and verification
// run is one row of `.pymtheg/shared/verification.sqlite`, so a run
// stays readable by its ID after the connection's in-memory window has moved
// on, and across connections. Only an initialised project keeps it (a check
// never creates `.pymtheg`). Rows are read one at a time; the typed model is
// not stored, and is derived again from the run's own sources when asked.
import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { json } from "../shared/identity.js";
import { openDatabase, storagePath } from "../storage/local.js";
import type { AgentRun } from "./workspace.js";

/** The newest runs kept; older rows are removed as new ones are written. */
export const historyLimit = 1000;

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
export function saveRun(history: RunHistory, run: AgentRun): void {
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
      db.exec("ROLLBACK");
      throw error;
    }
    history.error = null;
  } catch (error) {
    history.error = `Run history not kept: ${String(error)}`;
  }
}

/** A kept run by its ID, without its typed model; undefined if none. */
export function loadRun(history: RunHistory, id: string): AgentRun | undefined {
  const db = readable(history);
  const row = db?.prepare("SELECT body FROM runs WHERE id = ?").get(id) as
    | { body: string }
    | undefined;
  return row ? { ...(JSON.parse(row.body) as AgentRun), ir: null } : undefined;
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

export function closeHistory(history: RunHistory): void {
  history.db?.close();
  history.reader?.close();
  history.db = history.reader = null;
}
