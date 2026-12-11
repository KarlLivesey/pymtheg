// SPDX-License-Identifier: MIT
// Every stored graph row in a canonical order, for comparing an incremental
// store with a cold index of the same tree (C-22). Both stores must share
// the project id (symbol and link ids hash it); everything else is compared
// as stored: files with their results, symbols, links with reasons and
// targets, candidates, library targets, context files and failure markers.
//   node scripts/reindex/dump.ts <graph.db> <other graph.db>   (compare)
import { DatabaseSync } from "node:sqlite";

const TABLES = {
  graph_files: "path",
  graph_contexts: "path",
  graph_parse_failures: "path",
  graph_symbols: "id",
  graph_links: "id",
  graph_candidates: "link,symbol",
  graph_library_targets: "link,id,role",
};

/** Table name (and `project`) → canonical row strings, sorted. */
export type StoreRows = Record<keyof typeof TABLES | "project", string[]>;

/** A row as `JSON.parse` gives it back from a canonical row string. */
type Row = Record<string, unknown>;
/** A stored file's parsed body. */
type FileBody = {
  module?: string;
  version?: string;
  result: { data?: { surface?: unknown } };
};

/** Set a temporary store's SQLite page cache without changing its graph schema or indexing path. */
export function setPageCache(path: string, pages: number) {
  if (!Number.isSafeInteger(pages) || pages < 0 || pages > 262144)
    throw Error("Cache size must be 0 to 262144 pages");
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA default_cache_size = ${pages}`);
  } finally {
    db.close();
  }
}

/** Table name → canonical row strings, sorted. */
export function storeRows(path: string): StoreRows {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const rows = {} as StoreRows;
    for (const [table, order] of Object.entries(TABLES)) {
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
        .get(table);
      rows[table as keyof typeof TABLES] = exists
        ? db
            .prepare(`SELECT * FROM ${table} ORDER BY ${order}`)
            .all()
            .map((row) => JSON.stringify(row))
        : [];
    }
    rows.project = [
      String(
        db.prepare("SELECT value FROM graph_meta WHERE key='project'").get()
          ?.value,
      ),
    ];
    return rows;
  } finally {
    db.close();
  }
}

/**
 * Differences between two dumps: per table, rows only in `a` and only in `b`
 * (at most `limit` of each shown), and the counts. Empty when identical.
 */
export function compareRows(
  a: Record<string, string[]>,
  b: Record<string, string[]>,
  limit = 5,
) {
  const differences: {
    table: string;
    onlyIncremental: number;
    onlyCold: number;
    examples: { incremental: string[]; cold: string[] };
  }[] = [];
  for (const table of Object.keys(a)) {
    const left = new Set(a[table]);
    const right = new Set(b[table] ?? []);
    const onlyA = a[table]!.filter((row) => !right.has(row));
    const onlyB = (b[table] ?? []).filter((row) => !left.has(row));
    if (onlyA.length || onlyB.length)
      differences.push({
        table,
        onlyIncremental: onlyA.length,
        onlyCold: onlyB.length,
        examples: {
          incremental: onlyA.slice(0, limit).map((row) => row.slice(0, 600)),
          cold: onlyB.slice(0, limit).map((row) => row.slice(0, 600)),
        },
      });
  }
  return differences;
}

/** C-27 cold comparisons across versions allow only the new cache metadata. */
export function withoutGoSurface(rows: StoreRows): StoreRows {
  return {
    ...rows,
    graph_files: rows.graph_files.map((line) => {
      const row = JSON.parse(line) as Row & { body: string };
      const file = JSON.parse(row.body) as FileBody;
      if (file.module !== "go" || file.version !== "32") return line;
      file.version = "31";
      if (file.result.data) delete file.result.data.surface;
      return JSON.stringify({ ...row, body: JSON.stringify(file) });
    }),
    graph_parse_failures: rows.graph_parse_failures.map((line) => {
      const row = JSON.parse(line) as Row;
      if (row.module === "go" && row.version === "32") row.version = "31";
      return JSON.stringify(row);
    }),
    graph_contexts: rows.graph_contexts.filter(
      (line) =>
        !/(?:^|\/)vendor\/modules\.txt$/.test(
          (JSON.parse(line) as { path: string }).path,
        ),
    ),
  };
}

/**
 * Cold comparisons across builds: each module version carries a hash of the
 * module's source, so a changed module's version string differs (a record
 * can repeat it, as its analyzer); everything else is compared.
 */
export function withoutVersions(rows: StoreRows): StoreRows {
  return {
    ...rows,
    graph_files: rows.graph_files.map((line) => {
      const row = JSON.parse(line) as Row & { body: string };
      const { version } = JSON.parse(row.body) as FileBody;
      const body = version ? row.body.split(version).join("*") : row.body;
      return JSON.stringify({ ...row, body });
    }),
    graph_parse_failures: rows.graph_parse_failures.map((line) => {
      const row = JSON.parse(line) as Row;
      row.version = "*";
      return JSON.stringify(row);
    }),
  };
}

/** C-36 cold comparisons across a Rust module version change compare everything else. */
export function withRustVersion(
  rows: StoreRows,
  from: string,
  to: string,
): StoreRows {
  return {
    ...rows,
    graph_files: rows.graph_files.map((line) => {
      const row = JSON.parse(line) as Row & { body: string };
      const file = JSON.parse(row.body) as FileBody;
      if (file.module !== "rust" || file.version !== from) return line;
      file.version = to;
      return JSON.stringify({ ...row, body: JSON.stringify(file) });
    }),
    graph_parse_failures: rows.graph_parse_failures.map((line) => {
      const row = JSON.parse(line) as Row;
      if (row.module === "rust" && row.version === from) row.version = to;
      return JSON.stringify(row);
    }),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [left, right] = process.argv.slice(2);
  const differences = compareRows(storeRows(left!), storeRows(right!));
  console.log(JSON.stringify(differences, null, 1));
  process.exitCode = differences.length ? 1 : 0;
}
