// SPDX-License-Identifier: MIT
// The folder levels of Studio's code graph. A rebuildable rollup of the
// stored graph, kept in its own SQLite file beside the graph, holds each
// file's declaration count and the links between each pair of files counted
// by kind and class. It is built inside SQLite once per index (nothing is
// held in memory) and kept across Studio sessions. A folder level is one
// bounded query of the rollup: its children (the largest, up to a limit) and
// the counted links between them.
import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import {
  checkedPath,
  MORE,
  OUTSIDE,
  STRUCTURE,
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
  /** Children beyond the node limit, merged into the node `@more`. */
  more: number;
}
export interface FolderLinks {
  dir: string;
  edges: CodeGraphEdge[];
  open: OpenCount[];
}

const NODE_LIMIT = 80;
const ROLLUP_VERSION = "1";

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
const PARTS = {
  files: [
    "DROP TABLE IF EXISTS files",
    "CREATE TABLE files(path TEXT PRIMARY KEY,symbols INTEGER NOT NULL) WITHOUT ROWID",
    `INSERT INTO files SELECT f.path,(SELECT count(*) FROM g.graph_symbols s WHERE s.file=f.path)
     FROM g.graph_files f`,
  ],
  pairs: [
    "DROP TABLE IF EXISTS pairs",
    "CREATE TABLE pairs(src TEXT NOT NULL,dst TEXT,kind TEXT NOT NULL,class TEXT NOT NULL,n INTEGER NOT NULL)",
    // One target: the link's own target.
    `INSERT INTO pairs SELECT l.file,t.file,l.kind,'resolved',count(*)
     FROM g.graph_links l JOIN g.graph_symbols t ON t.id=l.target
     WHERE l.kind<>'${STRUCTURE}' GROUP BY l.file,t.file,l.kind`,
    // A complete set of several targets: counted once per target file.
    `INSERT INTO pairs SELECT l.file,t.file,l.kind,'all-of',count(DISTINCT l.id)
     FROM g.graph_links l JOIN g.graph_candidates c ON c.link=l.id
     JOIN g.graph_symbols t ON t.id=c.symbol
     WHERE l.target IS NULL AND l.resolution='resolved' AND l.kind<>'${STRUCTURE}'
     GROUP BY l.file,t.file,l.kind`,
    // No target in the project: unknown, or libraries only.
    `INSERT INTO pairs SELECT l.file,NULL,l.kind,
       CASE WHEN l.resolution='unresolved' THEN 'unresolved' ELSE 'library' END,count(*)
     FROM g.graph_links l
     WHERE l.target IS NULL AND l.kind<>'${STRUCTURE}'
       AND NOT EXISTS (SELECT 1 FROM g.graph_candidates c WHERE c.link=l.id)
     GROUP BY l.file,l.kind,4`,
    "CREATE INDEX pairs_src ON pairs(src)",
    "CREATE INDEX pairs_dst ON pairs(dst)",
  ],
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

/** The node a path belongs to in the folder (`:prefix` is `dir/` or empty), as SQL. */
const childOf = (column: string) =>
  `CASE WHEN ${column} IS NULL THEN NULL
    WHEN substr(${column},1,:width)<>:prefix THEN '${OUTSIDE}'
    WHEN instr(substr(${column},:width+1),'/')>0
    THEN substr(${column},:width+1,instr(substr(${column},:width+1),'/')-1)
    ELSE substr(${column},:width+1) END`;

function folderBounds(dir: string) {
  checkedPath(dir);
  const prefix = dir ? dir + "/" : "";
  return {
    // '0' follows '/': [prefix, end) is every path under the folder.
    values: { prefix, width: prefix.length, end: dir ? dir + "0" : "" },
    inside: (column: string) =>
      dir ? `${column}>=:prefix AND ${column}<:end` : "1",
  };
}

/** SQLite refuses named values a statement does not use. */
function run(
  db: DatabaseSync,
  sql: string,
  values: Record<string, string | number>,
) {
  return db
    .prepare(sql)
    .all(
      Object.fromEntries(
        Object.entries(values).filter(([name]) => sql.includes(":" + name)),
      ),
    );
}

/** The children shown at this level: the largest, up to the node limit. */
function shownChildren(db: DatabaseSync, dir: string) {
  const { values, inside } = folderBounds(dir);
  const rows = run(
    db,
    `SELECT ${childOf("path")} AS id,count(*) AS files,sum(symbols) AS symbols,
       min(path) AS first,max(path) AS last
     FROM files WHERE ${inside("path")} GROUP BY id
     ORDER BY symbols DESC,id LIMIT ${NODE_LIMIT}`,
    values,
  );
  const [{ n }] = run(
    db,
    `SELECT count(DISTINCT ${childOf("path")}) AS n FROM files WHERE ${inside("path")}`,
    values,
  ) as [{ n: number }];
  return { rows, total: Number(n), prefix: values.prefix };
}

export function folderNodes(db: DatabaseSync, dir: string): FolderNodes {
  const { rows, total, prefix } = shownChildren(db, dir);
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
  return { dir, nodes, more: total - nodes.length };
}

export function folderLinks(db: DatabaseSync, dir: string): FolderLinks {
  const { values, inside } = folderBounds(dir);
  const shown = new Set(
    shownChildren(db, dir).rows.map((row) => row.id as string),
  );
  const node = (id: string) => (id === OUTSIDE || shown.has(id) ? id : MORE);
  const sums = `SELECT ${childOf("src")} AS a,${childOf("dst")} AS b,kind,class,sum(n) AS n FROM pairs`;
  const rows = [
    ...run(
      db,
      `${sums} WHERE ${inside("src")} GROUP BY a,b,kind,class`,
      values,
    ),
    // Links into the folder from outside it.
    ...(dir
      ? run(
          db,
          `${sums} WHERE ${inside("dst")} AND NOT (${inside("src")}) GROUP BY a,b,kind,class`,
          values,
        )
      : []),
  ];
  const edges = new Map<string, CodeGraphEdge>();
  const open = new Map<string, OpenCount>();
  for (const row of rows) {
    const a = node(row.a as string),
      kind = row.kind as string,
      count = Number(row.n);
    if (row.class === "unresolved" || row.class === "library") {
      const resolution = row.class;
      const key = JSON.stringify([a, kind, resolution]);
      const seen = open.get(key);
      if (seen) seen.count += count;
      else open.set(key, { node: a, kind, resolution, count });
      continue;
    }
    const b = node(row.b as string),
      edgeClass = row.class as EdgeClass;
    const key = JSON.stringify([a, b, kind, edgeClass]);
    const seen = edges.get(key);
    if (seen) seen.count += count;
    else edges.set(key, { from: a, to: b, kind, class: edgeClass, count });
  }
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
