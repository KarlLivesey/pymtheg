// SPDX-License-Identifier: MIT
// The graph by folder: what each folder holds and the links between its
// children. Read from the graph's per-file rollup (store-rollup.ts): each
// file's declaration count and the links between each pair of files counted
// by kind and class, kept current by every index run. A store indexed before
// the rollup existed gets the same rollup built here, inside SQLite in a file
// beside the graph, until its next index. A folder level is one bounded query
// of it: a page of its children, largest first, and the counted links between
// them.
import { DatabaseSync } from "node:sqlite";
import { RequestError } from "../shared/request-error.js";
import { createHash } from "node:crypto";
import { openDatabase } from "../storage/local.js";
import { rolledBack } from "../storage/write-lock.js";
import { rollupCurrent, rollupData, rollupStatements } from "./store-rollup.js";
import type { SqliteGraphStore } from "./store-connection.js";
import type { LinkClass } from "./store-view.js";

/** Where a link leads when that is not inside the folder. */
export const OUTSIDE = "@outside";

/** A project-relative folder: empty for the root; no `.`, `..` or empty segments. */
export function checkedPath(path: string): string {
  if (
    path !== "" &&
    (path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => !part || part === "." || part === ".."))
  )
    throw new RequestError(400, "Expected a project-relative POSIX path");
  return path;
}

/** In SQLite's binary order, '0' immediately follows '/'. The half-open
 * range includes every descendant of a non-root folder. */
export function folderRange(dir: string) {
  return { prefix: checkedPath(dir) + "/", end: dir + "0" };
}

/** The rollup a folder is read from: the graph's own, or one beside it. */
export interface FolderRollup {
  readonly db: DatabaseSync;
  /** Each file's `path` and `symbols`, and the pairs of files with their
   * links, as SQL, where these are not the rollup's own tables. */
  readonly files?: string;
  readonly pairs?: string;
  /** Holds one state of the database for a whole answer, where what the two
   * name can change; gives the function that lets it go. */
  readonly hold?: () => () => void;
}
/** The graph's own rollup, when an index has kept it current. */
export function currentRollup(
  store: SqliteGraphStore,
): FolderRollup | undefined {
  return rollupCurrent(store.db) ? store : undefined;
}

const ROLLUP_VERSION = "2";

/**
 * Opens the rollup beside the graph (in memory if that folder cannot be
 * written) and rebuilds it if the graph changed since it was built.
 */
export function openRollup(
  graphPath: string,
  rollupPath: string,
): FolderRollup {
  let db: DatabaseSync | undefined;
  try {
    db = openDatabase(rollupPath, { timeout: 0 });
    db.exec("PRAGMA journal_mode=WAL");
  } catch {
    db?.close();
    db = new DatabaseSync(":memory:");
  }
  try {
    db.exec(
      "CREATE TABLE IF NOT EXISTS rollup_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    // Read only by this connection: the rollup never writes the graph.
    db.prepare("ATTACH DATABASE ? AS g").run(graphPath);
    return { db };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** What identifies the graph's current contents, read without scanning it. */
function graphStamp(db: DatabaseSync): string {
  const meta = db
    .prepare("SELECT key,value FROM g.graph_meta ORDER BY key")
    .all()
    .map((row) => `${row.key as string}=${row.value as string}`)
    .join("\n");
  const sizes = db
    .prepare(
      "SELECT (SELECT max(rowid) FROM g.graph_links) AS links,(SELECT max(rowid) FROM g.graph_files) AS files,(SELECT max(rowid) FROM g.graph_symbols) AS symbols",
    )
    .get()!;
  return createHash("sha256")
    .update(
      `${ROLLUP_VERSION}\n${meta}\n${JSON.stringify([sizes.links, sizes.files, sizes.symbols])}`,
    )
    .digest("hex");
}

/** The rollup's two parts: files first (cheap), then the link pairs. */
const whole = rollupStatements("SELECT path FROM g.graph_files", "g.");
const PARTS = {
  files: [rollupData, "DELETE FROM graph_rollup_files", ...whole.files],
  pairs: [rollupData, "DELETE FROM graph_rollup_pairs", ...whole.pairs],
};

/** Rebuilds one part of the rollup if the graph changed since it was built. */
export function refreshRollup(
  { db }: FolderRollup,
  part: keyof typeof PARTS,
  check?: () => void,
): void {
  const stamp = graphStamp(db);
  const built = db
    .prepare("SELECT value FROM rollup_meta WHERE key=?")
    .get(part)?.value;
  if (built === stamp) return;
  db.exec("BEGIN");
  try {
    for (const step of PARTS[part]) {
      check?.();
      db.exec(step);
    }
    db.prepare(
      "INSERT INTO rollup_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    ).run(part, stamp);
    db.exec("COMMIT");
  } catch (error) {
    throw rolledBack(db, error);
  }
}

/** At the root every path is in scope. A NULL destination stays NULL. */
const rootChild = (column: string) =>
  `CASE WHEN instr(${column},'/')>0
    THEN substr(${column},1,instr(${column},'/')-1)
    ELSE ${column} END`;

const nestedChild = (column: string) =>
  `CASE WHEN ${column} IS NULL THEN NULL
    WHEN substr(${column},1,:width)<>:prefix THEN '${OUTSIDE}'
    WHEN instr(substr(${column},:width+1),'/')>0
    THEN substr(${column},:width+1,instr(substr(${column},:width+1),'/')-1)
    ELSE substr(${column},:width+1) END`;

/** What a query over a folder is made of: whether a path is `inside` it, and
 * the entry of it that a path is in (`childOf`). */
export function folderBounds(dir: string) {
  const range = dir ? folderRange(dir) : null;
  // SQLite substr counts Unicode code points.
  const values: Record<string, string | number> = range
    ? { ...range, width: [...range.prefix].length }
    : {};
  return {
    values,
    childOf: dir ? nestedChild : rootChild,
    inside: (column: string) =>
      dir ? `${column}>=:prefix AND ${column}<:end` : "1",
  };
}

export interface FolderChild {
  /** The child folder's or file's first path segment inside the folder. */
  id: string;
  files: number;
  symbols: number;
  /** The first and last path it holds; a file's own path twice. */
  first: string;
  last: string;
}
export interface FolderChildren {
  children: FolderChild[];
  /** The folder's children on every page. */
  total: number;
  /** The page read, from 1. */
  page: number;
}

/** One page of a folder's children, ranked by size with ties broken by id so
 * pages never overlap, or `byName`, folders first. With `holding`, the page
 * that has that child. */
export function folderChildren(
  rollup: FolderRollup,
  dir: string,
  size: number,
  at: { offset: number; byName?: boolean } | { holding: string },
): FolderChildren {
  const letGo = rollup.hold?.();
  try {
    return pageOfChildren(rollup, dir, size, at);
  } finally {
    letGo?.();
  }
}
function pageOfChildren(
  { db, files: rolledUp = "graph_rollup_files" }: FolderRollup,
  dir: string,
  size: number,
  at: { offset: number; byName?: boolean } | { holding: string },
): FolderChildren {
  const { values, inside, childOf } = folderBounds(dir);
  const children = `SELECT ${childOf("path")} AS id,sum(symbols) AS symbols,
    count(*) AS files,min(path) AS first,max(path) AS last
    FROM ${rolledUp} WHERE ${inside("path")} GROUP BY id`;
  const order = "symbols DESC,id";
  if ("holding" in at) {
    // A breadcrumb counts the siblings ahead of its child in the same
    // order. A missing child has no matches, so we open the first page.
    const rows = db
      .prepare(
        `WITH children AS (${children}), location AS (
          SELECT count(*) / ${size} AS pageIndex
          FROM children target CROSS JOIN children sibling
          WHERE target.id=:holding AND (sibling.symbols>target.symbols
            OR (sibling.symbols=target.symbols AND sibling.id<target.id))
        )
        SELECT *, (SELECT count(*) FROM children) AS total
        FROM children CROSS JOIN location ORDER BY ${order}
        LIMIT ${size} OFFSET (SELECT pageIndex * ${size} FROM location)`,
      )
      .all({ ...values, holding: at.holding });
    return {
      children: rows.map(folderChild),
      total: Number(rows[0]?.total ?? 0),
      page: Number(rows[0]?.pageIndex ?? 0) + 1,
    };
  }
  const { offset, byName } = at;
  const isFile = `first=${dir ? ":prefix||" : ""}id`;
  const rows = db
    .prepare(
      `WITH children AS (${children}) SELECT * FROM children ORDER BY ${byName ? `${isFile},lower(id),id` : order} LIMIT ${size} OFFSET :offset`,
    )
    .all({ ...values, offset });
  // A short last page follows exactly the previous pages. An empty page
  // after a re-index may be past the end, so count again in that case.
  let total = offset + rows.length;
  if (rows.length === size || (offset && !rows.length))
    total = Number(
      db
        .prepare(
          `SELECT count(DISTINCT ${childOf("path")}) AS n FROM ${rolledUp} WHERE ${inside("path")}`,
        )
        .get(values)!.n,
    );
  return {
    children: rows.map(folderChild),
    total,
    page: offset / size + 1,
  };
}
function folderChild(row: Record<string, unknown>): FolderChild {
  return {
    id: row.id as string,
    files: Number(row.files),
    symbols: Number(row.symbols),
    first: row.first as string,
    last: row.last as string,
  };
}

/** Links counted by child at each end, kind and class. `to` is null for
 * links that reach no declaration of the project. */
export type FolderLinkCount = [
  from: string,
  to: string | null,
  kind: string,
  reach: LinkClass,
  count: number,
];
/** The links from a folder's children and those into it from outside, where
 * `OUTSIDE` stands for the other files. Streamed: a folder can have many pairs. */
export function* folderLinkCounts(
  rollup: FolderRollup,
  dir: string,
  check?: () => void,
): Generator<FolderLinkCount> {
  const letGo = rollup.hold?.();
  try {
    yield* countedLinks(rollup, dir, check);
  } finally {
    letGo?.();
  }
}
function* countedLinks(
  { db, pairs = "graph_rollup_pairs" }: FolderRollup,
  dir: string,
  check?: () => void,
): Generator<FolderLinkCount> {
  const { values, inside, childOf } = folderBounds(dir);
  const scopes = [inside("src")];
  // Links into the folder from outside it.
  if (dir) scopes.push(`${inside("dst")} AND NOT (${inside("src")})`);
  for (const where of scopes) {
    check?.();
    const rows = db.prepare(
      `SELECT ${childOf("src")} AS a,${childOf("dst")} AS b,kind,class,sum(n)
       FROM ${pairs} WHERE ${where} GROUP BY a,b,kind,class`,
    );
    rows.setReturnArrays(true);
    for (const row of rows.iterate(values)) {
      check?.();
      yield row as unknown as FolderLinkCount;
    }
  }
}
