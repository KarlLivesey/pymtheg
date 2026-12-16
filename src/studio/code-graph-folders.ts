// SPDX-License-Identifier: MIT
// The folder levels of Studio's code graph. They read the graph's per-file
// rollup (src/graph/store-rollup.ts): each file's declaration count and the
// links between each pair of files counted by kind and class, kept current by
// every index run. A store indexed before the rollup existed gets the same
// rollup built here, inside SQLite in a file beside the graph, until its next
// index. A folder level is one bounded query of it: its children (the
// largest, up to a limit) and the counted links between them.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { FOLDER_PAGE_SIZE } from "../shared/graph-pages.js";
import { rollupData, rollupStatements } from "../graph/store-rollup.js";
import {
  checkedPath,
  MORE,
  OUTSIDE,
  type CodeGraphEdge,
  type EdgeClass,
  type OpenCount,
} from "./code-graph.js";

export interface FolderNode {
  /** The node id at this level: a child folder's or file's first path segment. */
  id: string;
  /** What the node shows: a folder chain with one entry is shown as one node. */
  label: string;
  /** The folder to open, or the file. */
  path: string;
  type: "dir" | "file";
  files: number;
  symbols: number;
}
export interface FolderNodes {
  dir: string;
  nodes: FolderNode[];
  /** The page found when navigating up from a child. */
  page?: number;
  /** Children on other pages, merged into the node `@more`. */
  more: number;
}
export interface FolderLinks {
  dir: string;
  edges: CodeGraphEdge[];
  open: OpenCount[];
}

const ROLLUP_VERSION = "2";

/**
 * Opens the rollup beside the graph (in memory if that folder cannot be
 * written) and rebuilds it if the graph changed since it was built.
 */
export function openRollup(
  graphPath: string,
  rollupPath: string,
): DatabaseSync {
  let db: DatabaseSync;
  try {
    db = new DatabaseSync(rollupPath);
    db.exec("PRAGMA journal_mode=WAL");
  } catch {
    db = new DatabaseSync(":memory:");
  }
  db.exec(
    "CREATE TABLE IF NOT EXISTS rollup_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  // Read only by this connection: the rollup never writes the graph.
  db.prepare("ATTACH DATABASE ? AS g").run(graphPath);
  return db;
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
  db: DatabaseSync,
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
    db.exec("ROLLBACK");
    throw error;
  }
}

/** At the root every path is in scope. A NULL destination stays NULL. */
const rootChild = (column: string) =>
  `CASE WHEN instr(${column},'/')>0
    THEN substr(${column},1,instr(${column},'/')-1)
    ELSE ${column} END`;

const folderChild = (column: string) =>
  `CASE WHEN ${column} IS NULL THEN NULL
    WHEN substr(${column},1,:width)<>:prefix THEN '${OUTSIDE}'
    WHEN instr(substr(${column},:width+1),'/')>0
    THEN substr(${column},:width+1,instr(substr(${column},:width+1),'/')-1)
    ELSE substr(${column},:width+1) END`;

function folderBounds(dir: string) {
  checkedPath(dir);
  const prefix = dir ? dir + "/" : "";
  // SQLite substr counts Unicode code points. '0' follows '/', so
  // [prefix, end) covers every path under the folder.
  const values: Record<string, string | number> = dir
    ? { prefix, width: [...prefix].length, end: dir + "0" }
    : {};
  return {
    prefix,
    values,
    childOf: dir ? folderChild : rootChild,
    inside: (column: string) =>
      dir ? `${column}>=:prefix AND ${column}<:end` : "1",
  };
}

/** Rank all children by size, breaking ties by ID so pages never overlap. */
function shownChildren(
  db: DatabaseSync,
  { values, inside, childOf }: ReturnType<typeof folderBounds>,
  view: "nodes" | "links",
  offset: number,
  anchor: string,
) {
  // Links need only the IDs, ranked exactly as the nodes are.
  const details =
    view === "nodes"
      ? ",count(*) AS files,min(path) AS first,max(path) AS last"
      : "";
  const children = `SELECT ${childOf("path")} AS id,sum(symbols) AS symbols${details}
    FROM graph_rollup_files WHERE ${inside("path")} GROUP BY id`;
  const order = "symbols DESC,id";
  // A breadcrumb counts the siblings ahead of its child in the same
  // order. A missing child has no matches, so we open the first page.
  if (anchor)
    return db
      .prepare(
        `WITH children AS (${children}), location AS (
          SELECT count(*) / ${FOLDER_PAGE_SIZE} AS pageIndex
          FROM children target CROSS JOIN children sibling
          WHERE target.id=:anchor AND (sibling.symbols>target.symbols
            OR (sibling.symbols=target.symbols AND sibling.id<target.id))
        )
        SELECT *, (SELECT count(*) FROM children) AS total
        FROM children CROSS JOIN location ORDER BY ${order}
        LIMIT ${FOLDER_PAGE_SIZE} OFFSET (SELECT pageIndex * ${FOLDER_PAGE_SIZE} FROM location)`,
      )
      .all({ ...values, anchor });
  return db
    .prepare(
      `${children} ORDER BY ${order} LIMIT ${FOLDER_PAGE_SIZE} OFFSET :offset`,
    )
    .all({ ...values, offset });
}

export function folderNodes(
  db: DatabaseSync,
  dir: string,
  offset = 0,
  anchor = "",
): FolderNodes {
  const bounds = folderBounds(dir);
  const { prefix, values, inside, childOf } = bounds;
  const rows = shownChildren(db, bounds, "nodes", offset, anchor);
  // A short last page hides exactly the previous pages. An empty page
  // after a re-index may be past the end, so count again in that case.
  let more = offset;
  if (anchor) more = Number(rows[0]?.total ?? 0) - rows.length;
  else if (rows.length === FOLDER_PAGE_SIZE || (offset && !rows.length)) {
    const { n } = db
      .prepare(
        `SELECT count(DISTINCT ${childOf("path")}) AS n FROM graph_rollup_files WHERE ${inside("path")}`,
      )
      .get(values) as { n: number };
    more = Number(n) - rows.length;
  }
  const nodes = rows
    .map((row): FolderNode => {
      const id = row.id as string,
        first = row.first as string,
        files = Number(row.files);
      const file = files === 1 && first === prefix + id;
      // The paths' common folder: a one-child folder chain is one node.
      const path = file ? first : commonFolder(first, row.last as string);
      return {
        id,
        label: path.slice(prefix.length),
        path,
        type: file ? "file" : "dir",
        files,
        symbols: Number(row.symbols),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return {
    dir,
    nodes,
    more,
    ...(anchor ? { page: Number(rows[0]?.pageIndex ?? 0) + 1 } : {}),
  };
}

export function folderLinks(
  db: DatabaseSync,
  dir: string,
  offset = 0,
  check?: () => void,
  anchor = "",
): FolderLinks {
  const bounds = folderBounds(dir);
  const { values, inside, childOf } = bounds;
  const shown = new Set(
    shownChildren(db, bounds, "links", offset, anchor).map(
      (row) => row.id as string,
    ),
  );
  const node = (id: string) => (id === OUTSIDE || shown.has(id) ? id : MORE);
  const edges = new Map<string, CodeGraphEdge>();
  const open = new Map<string, OpenCount>();
  // A single displayed edge can cover many child pairs. Stream the raw
  // columns into the visible counts without retaining a row per pair.
  function countPairs(where: string) {
    check?.();
    const rows = db.prepare(
      `SELECT ${childOf("src")} AS a,${childOf("dst")} AS b,kind,class,sum(n)
       FROM graph_rollup_pairs WHERE ${where} GROUP BY a,b,kind,class`,
    );
    rows.setReturnArrays(true);
    const pairs = rows.iterate(values) as Iterable<
      | [string, string, string, EdgeClass, number]
      | [string, null, string, OpenCount["resolution"], number]
    >;
    for (const [src, dst, kind, resolution, count] of pairs) {
      check?.();
      const a = node(src);
      if (dst === null) {
        const key = JSON.stringify([a, kind, resolution]);
        const seen = open.get(key);
        if (seen) seen.count += count;
        else open.set(key, { node: a, kind, resolution, count });
        continue;
      }
      const b = node(dst);
      const key = JSON.stringify([a, b, kind, resolution]);
      const seen = edges.get(key);
      if (seen) seen.count += count;
      else edges.set(key, { from: a, to: b, kind, class: resolution, count });
    }
  }
  countPairs(inside("src"));
  // Links into the folder from outside it.
  if (dir) countPairs(`${inside("dst")} AND NOT (${inside("src")})`);
  return { dir, edges: [...edges.values()], open: [...open.values()] };
}

/** The deepest folder holding two paths (the first and last of a sorted set hold all). */
function commonFolder(first: string, last: string): string {
  const a = first.split("/").slice(0, -1),
    b = last.split("/").slice(0, -1);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return a.slice(0, i).join("/");
}
