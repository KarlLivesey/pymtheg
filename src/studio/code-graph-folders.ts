// SPDX-License-Identifier: MIT
// The folder levels of Studio's code graph. Two small aggregates of the
// stored graph are read once per index: every file with its declaration
// count, and the links between each pair of files counted by kind and class.
// Their size follows the number of files and of linked file pairs, not the
// number of links. Every folder level is then counted from them in memory.
import type { SqliteGraphStore } from "../graph/store.js";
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
/** Every indexed file (sorted) with its declaration count. */
export interface ProjectFiles {
  paths: string[];
  symbols: number[];
}
type PairClass = EdgeClass | OpenCount["resolution"];
/** Links counted per (source file, target file, kind, class); `to` -1 for none. */
export interface FilePairs {
  from: number[];
  to: number[];
  kind: string[];
  class: PairClass[];
  count: number[];
}

const NODE_LIMIT = 80;

export function projectFiles(store: SqliteGraphStore): ProjectFiles {
  store.readCheckpoint?.();
  const counts = new Map<string, number>();
  for (const row of store.db
    .prepare("SELECT file,count(*) AS n FROM graph_symbols GROUP BY file")
    .iterate())
    counts.set(row.file as string, Number(row.n));
  store.readCheckpoint?.();
  const paths = store.db
    .prepare("SELECT path FROM graph_files ORDER BY path")
    .all()
    .map((row) => row.path as string);
  return { paths, symbols: paths.map((path) => counts.get(path) ?? 0) };
}

export function filePairs(
  store: SqliteGraphStore,
  files: ProjectFiles,
): FilePairs {
  const index = new Map(files.paths.map((path, i) => [path, i]));
  const pairs: FilePairs = {
    from: [],
    to: [],
    kind: [],
    class: [],
    count: [],
  };
  const add = (
    from: unknown,
    to: unknown,
    kind: unknown,
    pairClass: PairClass,
    count: number,
  ) => {
    const a = index.get(from as string);
    if (a === undefined || count <= 0) return;
    pairs.from.push(a);
    pairs.to.push(to === null ? -1 : (index.get(to as string) ?? -1));
    pairs.kind.push(kind as string);
    pairs.class.push(pairClass);
    pairs.count.push(count);
  };
  // Links of a complete set of several targets: one per target file.
  const allOf = `FROM graph_candidates c JOIN graph_links l ON l.id=c.link
    WHERE l.target IS NULL AND l.resolution='resolved' AND l.kind<>'${STRUCTURE}'`;
  store.readCheckpoint?.();
  for (const row of store.db
    .prepare(
      `SELECT l.file AS a,t.file AS b,l.kind AS kind,count(DISTINCT l.id) AS n ${allOf.replace(
        "WHERE",
        "JOIN graph_symbols t ON t.id=c.symbol WHERE",
      )} GROUP BY l.file,t.file,l.kind`,
    )
    .iterate())
    add(row.a, row.b, row.kind, "all-of", Number(row.n));
  const sets = new Map<string, number>();
  store.readCheckpoint?.();
  for (const row of store.db
    .prepare(
      `SELECT l.file AS a,l.kind AS kind,count(DISTINCT l.id) AS n ${allOf} GROUP BY l.file,l.kind`,
    )
    .iterate())
    sets.set(JSON.stringify([row.a, row.kind]), Number(row.n));
  store.readCheckpoint?.();
  for (const row of store.db
    .prepare(
      `SELECT l.file AS a,t.file AS b,l.kind AS kind,l.resolution AS resolution,count(*) AS n
       FROM graph_links l LEFT JOIN graph_symbols t ON t.id=l.target
       WHERE l.kind<>'${STRUCTURE}' GROUP BY l.file,t.file,l.kind,l.resolution`,
    )
    .iterate()) {
    const n = Number(row.n);
    if (row.b !== null) add(row.a, row.b, row.kind, "resolved", n);
    else if (row.resolution === "unresolved")
      add(row.a, null, row.kind, "unresolved", n);
    // A resolved link without one target is a set of several targets; the
    // sets with no checkout member reach only libraries.
    else
      add(
        row.a,
        null,
        row.kind,
        "library",
        row.resolution === "resolved"
          ? n - (sets.get(JSON.stringify([row.a, row.kind])) ?? 0)
          : n,
      );
  }
  return pairs;
}

/** Each file's node in `dir`: its first path segment below it, or OUTSIDE. */
function childrenOf(files: ProjectFiles, dir: string): string[] {
  const prefix = dir ? dir + "/" : "";
  return files.paths.map((path) => {
    if (!path.startsWith(prefix)) return OUTSIDE;
    const rest = path.slice(prefix.length),
      slash = rest.indexOf("/");
    return slash < 0 ? rest : rest.slice(0, slash);
  });
}

/** The children shown at this level: the largest, up to the node limit. */
function shownChildren(files: ProjectFiles, children: string[]) {
  const sizes = new Map<string, { files: number[]; symbols: number }>();
  children.forEach((child, i) => {
    if (child === OUTSIDE) return;
    const size = sizes.get(child) ?? { files: [], symbols: 0 };
    size.files.push(i);
    size.symbols += files.symbols[i]!;
    sizes.set(child, size);
  });
  const ranked = [...sizes].sort(
    ([a, x], [b, y]) => y.symbols - x.symbols || a.localeCompare(b),
  );
  return {
    sizes,
    shown: new Set(ranked.slice(0, NODE_LIMIT).map(([id]) => id)),
  };
}

export function folderNodes(files: ProjectFiles, dir: string): FolderNodes {
  checkedPath(dir);
  const prefix = dir ? dir + "/" : "";
  const { sizes, shown } = shownChildren(files, childrenOf(files, dir));
  const nodes = [...shown]
    .map((id): FolderNode => {
      const size = sizes.get(id)!;
      const paths = size.files.map((i) => files.paths[i]!);
      const file = paths.length === 1 && paths[0] === prefix + id;
      const path = file ? paths[0]! : commonFolder(paths);
      return {
        id,
        label: path.slice(prefix.length),
        path,
        type: file ? "file" : "dir",
        files: paths.length,
        symbols: size.symbols,
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
  return { dir, nodes, more: sizes.size - shown.size };
}

export function folderLinks(
  files: ProjectFiles,
  pairs: FilePairs,
  dir: string,
): FolderLinks {
  checkedPath(dir);
  const children = childrenOf(files, dir);
  const { shown } = shownChildren(files, children);
  const node = (file: number) => {
    const child = children[file]!;
    return child === OUTSIDE || shown.has(child) ? child : MORE;
  };
  const edges = new Map<string, CodeGraphEdge>();
  const open = new Map<string, OpenCount>();
  for (let i = 0; i < pairs.from.length; i++) {
    const a = node(pairs.from[i]!),
      kind = pairs.kind[i]!,
      pairClass = pairs.class[i]!,
      count = pairs.count[i]!;
    if (pairClass === "unresolved" || pairClass === "library") {
      if (a === OUTSIDE) continue;
      const key = JSON.stringify([a, kind, pairClass]);
      const seen = open.get(key);
      if (seen) seen.count += count;
      else open.set(key, { node: a, kind, resolution: pairClass, count });
      continue;
    }
    const b = node(pairs.to[i]!);
    if (a === OUTSIDE && b === OUTSIDE) continue;
    const key = JSON.stringify([a, b, kind, pairClass]);
    const seen = edges.get(key);
    if (seen) seen.count += count;
    else edges.set(key, { from: a, to: b, kind, class: pairClass, count });
  }
  return { dir, edges: [...edges.values()], open: [...open.values()] };
}

/** The deepest folder holding every path (a one-child folder chain is one node). */
function commonFolder(paths: string[]): string {
  let parts = paths[0]!.split("/").slice(0, -1);
  for (const path of paths) {
    const other = path.split("/");
    let i = 0;
    while (i < parts.length && i < other.length - 1 && parts[i] === other[i])
      i++;
    parts = parts.slice(0, i);
  }
  return parts.join("/");
}
