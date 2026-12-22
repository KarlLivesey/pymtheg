// SPDX-License-Identifier: MIT
// Compares everything two graph stores hold, record by record (C-22): an
// incremental store with a cold index of the same tree, or two builds'
// cold indexes. Both must share the project id (symbol and link ids hash
// it). The store itself says what it holds (src/graph/store-dump.ts).
//   node scripts/reindex/dump.ts <graph.db> <other graph.db>   (compare)
import { DatabaseSync } from "node:sqlite";
import { close, openSqliteGraphStore } from "../../dist/graph/store.js";
import { graphRows, type GraphRows } from "../../dist/graph/store-dump.js";

export type StoreRows = GraphRows;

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

/** Everything the graph at `path` holds, as sorted texts. */
export function storeRows(
  path: string,
  options?: { versions?: boolean },
): StoreRows {
  const store = openSqliteGraphStore(path, undefined, { readOnly: true });
  try {
    return graphRows(store, options);
  } finally {
    close(store);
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

if (import.meta.url === `file://${process.argv[1]}`) {
  const [left, right] = process.argv.slice(2);
  const differences = compareRows(storeRows(left!), storeRows(right!));
  console.log(JSON.stringify(differences, null, 1));
  process.exitCode = differences.length ? 1 : 0;
}
