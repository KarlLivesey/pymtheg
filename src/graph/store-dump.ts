// SPDX-License-Identifier: MIT
// Everything a graph holds, as sorted text, for telling whether two graphs
// are the same: an incremental one and a cold one, or those of two builds.
// Ids hash the project id, so both graphs must share it.
import type { DatabaseSync } from "node:sqlite";
import type { SqliteGraphStore } from "./store-connection.js";

const ROWS = {
  files: "graph_files ORDER BY path",
  contexts: "graph_contexts ORDER BY path",
  parseFailures: "graph_parse_failures ORDER BY path",
  symbols: "graph_symbols ORDER BY id",
  links: "graph_links ORDER BY id",
  candidates: "graph_candidates ORDER BY link,symbol",
  libraryTargets: "graph_library_targets ORDER BY link,id,role",
};

/** What the graph holds → one text per record, sorted; and its project id. */
export type GraphRows = Record<keyof typeof ROWS | "project", string[]>;

const texts = (db: DatabaseSync, rows: string) =>
  Array.from(db.prepare(`SELECT * FROM ${rows}`).iterate(), (row) =>
    JSON.stringify(row),
  );

/**
 * The files with their results, context files, failure markers, symbols and
 * links with their targets. Without `versions`, the version of the module
 * that made a record reads "*" (it hashes the module's source, so it differs
 * between builds; a record can repeat it, as its analyzer).
 */
export function graphRows(
  store: SqliteGraphStore,
  { versions = true } = {},
): GraphRows {
  store.readCheckpoint?.();
  const rows = { project: [store.projectId] } as GraphRows;
  for (const [name, from] of Object.entries(ROWS))
    rows[name as keyof typeof ROWS] = texts(store.db, from);
  if (versions) return rows;
  type Row = { body: string; version: string | null };
  rows.files = rows.files.map((text) => {
    const row = JSON.parse(text) as Row;
    const { version } = JSON.parse(row.body) as { version?: string };
    if (version) row.body = row.body.split(version).join("*");
    return JSON.stringify(row);
  });
  rows.parseFailures = rows.parseFailures.map((text) =>
    JSON.stringify({ ...(JSON.parse(text) as Row), version: "*" }),
  );
  return rows;
}

/** The totals kept per file for folders, and how many files wait for theirs. */
export function rollupRows({ db }: SqliteGraphStore) {
  return {
    files: texts(db, "graph_rollup_files ORDER BY path"),
    pairs: texts(db, "graph_rollup_pairs ORDER BY src,dst,kind,class"),
    waiting: texts(db, "graph_rollup_dirty").length,
  };
}

/** Counters of the runs that claimed a store, and no content: a repaired one
 * has one more than a clean one. */
const RUN_COUNTERS = new Set([
  "index-generation",
  "index-sequence",
  "completion-sequence",
]);

/**
 * Every row of every table but the run counters, by table, sorted: for
 * telling whether a killed and repaired store holds just what a clean one
 * does, its completion, notes and rollup marks included.
 */
export function storedRows({ db }: SqliteGraphStore): Record<string, string[]> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    .all() as { name: string }[];
  return Object.fromEntries(
    tables.map(({ name }) => [
      name,
      db
        .prepare(`SELECT * FROM ${name}`)
        .all()
        .filter(
          (row) =>
            name !== "graph_meta" || !RUN_COUNTERS.has(row.key as string),
        )
        .map((row) => JSON.stringify(Object.values(row)))
        .sort(),
    ]),
  );
}
