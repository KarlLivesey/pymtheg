// SPDX-License-Identifier: MIT
// Studio's code graph reads. The stored graph is shown one level at a time:
// the folders and files directly inside a folder (code-graph-folders.ts), or
// the declarations of one file (here). Links between the shown nodes are
// counted, never listed; a file's level reads only that file's own links.
import { FILE_PAGE_SIZE } from "../shared/graph-pages.js";
import { extendLineStarts, lineOf } from "../shared/lines.js";
import { linkEnd } from "../graph/store-link-ends.js";
import { fileSummaryIndex } from "../graph/store-schema.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";

/**
 * How a counted link reaches its target. `resolved`: one target.
 * `all-of`: a complete set of several targets that are all real (each one
 * gets the link). Links whose target cannot be known, or that only reach a
 * library outside the project, are counted per node in `open` instead.
 */
export type EdgeClass = "resolved" | "all-of";
export interface CodeGraphEdge {
  from: string;
  to: string;
  kind: string;
  class: EdgeClass;
  count: number;
}
export interface OpenCount {
  node: string;
  kind: string;
  resolution: "unresolved" | "library";
  count: number;
}
export interface SymbolNode {
  id: string;
  name: string;
  /** The graph's scoped identity, e.g. `Cart.add` (what code links name). */
  identity: string;
  kind: string;
  line: number;
  /** The shown declaration that contains this one, if any. */
  parent: string | null;
  /** Nested declarations folded into this node (locals, members, parameters). */
  folded: number;
  /** The first line of the declaration's documentation comment, if recorded. */
  note: string | null;
}
export interface FileNode {
  id: string;
  path: string;
}
export interface FileView {
  path: string;
  exists: boolean;
  module: string | null;
  status: string | null;
  symbols: SymbolNode[];
  page: number;
  /** Declarations on other pages, merged into the node `@more`. */
  more: number;
  /** Other files this file's links reach or come from (`file:` ids). */
  files: FileNode[];
  /** Other files beyond the limit, merged into the node `@others`. */
  otherFiles: number;
  edges: CodeGraphEdge[];
  open: OpenCount[];
}

/** `contains` records nesting; it is shown as structure, not as a dependency. */
export const STRUCTURE = "contains";
/** The file node already represents the file symbol. Go and Rust give it
 * the key "file", TypeScript and JavaScript "module". A real declaration
 * can have the same range and even the same kind (an inline Rust module). */
export const FILE_SYMBOL =
  "kind IN ('file','module') AND json_extract(body,'$.key') IN ('file','module')";
export const OUTSIDE = "@outside",
  MORE = "@more",
  OTHERS = "@others",
  FILE_ITSELF = "@file";
/** Declaration kinds whose nested declarations are locals (folded). */
const BODY_KINDS = new Set([
  "function",
  "method",
  "constructor",
  "getter",
  "setter",
]);
/** Members that are data, folded into the declaration that holds them. */
const FOLDED_KINDS = new Set(["field", "property", "parameter", "variant"]);
const FILE_LIMIT = 24;

/** A project-relative folder: empty for the root; no `.`, `..` or empty segments. */
export function checkedPath(path: string): string {
  if (
    path !== "" &&
    (path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => !part || part === "." || part === ".."))
  )
    throw Error("Expected a project-relative POSIX path");
  return path;
}

/** In SQLite's binary order, '0' immediately follows '/'. The half-open
 * range includes every descendant of a non-root folder. */
export function folderRange(dir: string) {
  return { prefix: checkedPath(dir) + "/", end: dir + "0" };
}

function openCounts(
  rows: Record<string, unknown>[],
  node: (id: string) => string,
): OpenCount[] {
  const counts = new Map<string, OpenCount>();
  for (const row of rows) {
    const item = {
      node: node(row.node as string),
      kind: row.kind as string,
      resolution: row.resolution as OpenCount["resolution"],
      count: Number(row.n),
    };
    const key = JSON.stringify([item.node, item.kind, item.resolution]);
    const seen = counts.get(key);
    if (seen) seen.count += item.count;
    else counts.set(key, item);
  }
  return [...counts.values()];
}

interface Declaration {
  id: string;
  name: string;
  identity: string;
  kind: string;
  start: number;
  end: number;
  scoped: boolean;
  note: string | null;
}

/** Match the expression stored in the summary index to avoid reading source. */
const diagnostic = "json_extract(body,'$.result.diagnostics[0]')";
export const firstDiagnostic = `json_extract(${diagnostic},'$.message')`;

export function fileSummary(store: SqliteGraphStore, path: string) {
  const db = store.db;
  return db
    .prepare(
      `SELECT status,json_extract(body,'$.module') AS module,
         CASE WHEN status IN ('failed','partial') THEN
           ${firstDiagnostic}
         END AS diagnostic,
         CASE WHEN status IN ('failed','partial') THEN
           json_extract(${diagnostic},'$.range.start')
         END AS diagnosticStart
       FROM graph_files${fileSummaryIndex(db)} WHERE path=?`,
    )
    .get(path);
}

export interface GraphSource {
  path: string;
  text: string;
  starts: number[];
  complete: boolean;
}

/** The last file opened in one data version of the graph. */
export interface SourceCache {
  file?: GraphSource;
}

export function fileSource(
  store: SqliteGraphStore,
  path: string,
  cache?: SourceCache,
): GraphSource {
  if (cache?.file?.path === path) return cache.file;
  const text = graphStore.fileSnapshot(store, path)?.text ?? "";
  const file = { path, text, starts: [0], complete: false };
  if (cache) cache.file = file;
  return file;
}

/** A direct jump needs only a prefix. The file view indexes every line. */
export function sourceLines(file: GraphSource, through = file.text.length) {
  if (!file.complete)
    file.complete = extendLineStarts(file.text, file.starts, through);
  return file.starts;
}

export interface SourceContext {
  line: number;
  firstLine: number;
  lines: string[];
}

/** Keep the reported position in view even on a long line or at EOF. */
export function sourceContext(
  file: GraphSource,
  offset: number,
): SourceContext | undefined {
  const width = 160;
  const { text, starts } = file;
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const line = lineOf(sourceLines(file, offset), offset);
  if (starts[line] !== undefined) sourceLines(file, starts[line]);
  const firstLine = Math.max(1, line - 1);
  const lines: string[] = [];
  for (let i = firstLine - 1; i <= line && i < starts.length; i++) {
    const start = starts[i]!;
    let end = starts[i + 1] === undefined ? text.length : starts[i + 1]! - 1;
    if (text[end - 1] === "\r") end--;
    const from =
      i === line - 1
        ? Math.max(start, Math.min(offset - width / 2, end - width))
        : start;
    const to = Math.min(end, from + width);
    const part = text
      .slice(from, to)
      .replace(/^\p{Surrogate}|\p{Surrogate}$/gu, "");
    lines.push((from > start ? "…" : "") + part + (to < end ? "…" : ""));
  }
  // Cached excerpts must not retain the whole source through sliced strings.
  return { line, firstLine, lines: structuredClone(lines) };
}

/** Fold before paging. A nested declaration follows its owner, including
 * when search opens it directly or an edge leads to a different page. */
function declarationPage(
  declarations: Declaration[],
  starts: number[],
  page: number,
  anchor: string,
) {
  const owner = new Map<string, string>();
  const folded = new Map<string, number>();
  const visible: Declaration[] = [];
  const enclosing: Declaration[] = [];
  for (const d of declarations) {
    while (enclosing.length && enclosing.at(-1)!.end <= d.start)
      enclosing.pop();
    if (
      d.scoped ||
      FOLDED_KINDS.has(d.kind) ||
      enclosing.some((c) => BODY_KINDS.has(c.kind))
    ) {
      const parent = enclosing.at(-1);
      const id = parent ? owner.get(parent.id)! : FILE_ITSELF;
      owner.set(d.id, id);
      folded.set(id, (folded.get(id) ?? 0) + 1);
    } else {
      owner.set(d.id, d.id);
      visible.push(d);
    }
    enclosing.push(d);
  }
  if (anchor) {
    const target = owner.get(anchor);
    const index = visible.findIndex((d) => d.id === target);
    page = 1 + Math.floor(Math.max(0, index) / FILE_PAGE_SIZE);
  }
  const offset = (page - 1) * FILE_PAGE_SIZE;
  const slice = visible.slice(offset, offset + FILE_PAGE_SIZE);
  const shown = new Set(slice.map((d) => d.id));
  const stack: Declaration[] = [];
  const symbols = slice.map((d): SymbolNode => {
    while (stack.length && stack.at(-1)!.end <= d.start) stack.pop();
    const parent = stack.at(-1)?.id ?? null;
    stack.push(d);
    return {
      id: d.id,
      name: d.name,
      identity: d.identity,
      kind: d.kind,
      line: lineOf(starts, d.start),
      parent,
      folded: folded.get(d.id) ?? 0,
      note: d.note,
    };
  });
  function local(id: string | null) {
    const target = id && owner.get(id);
    if (!target || target === FILE_ITSELF) return FILE_ITSELF;
    return shown.has(target) ? target : MORE;
  }
  return {
    symbols,
    more: visible.length - symbols.length,
    current: page,
    local,
  };
}

export function fileView(
  store: SqliteGraphStore,
  path: string,
  cache?: SourceCache,
  page = 1,
  anchor = "",
): FileView {
  checkedPath(path);
  const db = store.db;
  store.readCheckpoint?.();
  const file = fileSummary(store, path);
  const starts = sourceLines(fileSource(store, path, cache));
  const declarations: Declaration[] = db
    .prepare(
      // One parse of each body for all the fields read from it.
      `SELECT id,name,kind,json_extract(body,'$.identity','$.range.start',
        '$.range.end','$.data.scoped','$.data.doc') AS fields
       FROM graph_symbols WHERE file=? AND NOT (${FILE_SYMBOL})`,
    )
    .all(path)
    .map((row) => {
      const [identity, start, end, scoped, doc] = JSON.parse(
        row.fields as string,
      ) as [string, number, number, unknown, string | null];
      return {
        id: row.id as string,
        name: row.name as string,
        identity,
        kind: row.kind as string,
        start: Number(start),
        end: Number(end),
        scoped: !!scoped,
        note: doc?.split("\n")[0]?.slice(0, 240) ?? null,
      };
    })
    .sort((a, b) => a.start - b.start || b.end - a.end);
  const { symbols, more, current, local } = declarationPage(
    declarations,
    starts,
    page,
    anchor,
  );
  const fileCounts = new Map<string, number>();
  const edges = new Map<string, CodeGraphEdge>();
  const add = (
    from: string,
    to: string,
    kind: string,
    edgeClass: EdgeClass,
    count: number,
  ) => {
    if (from === to) return;
    const key = JSON.stringify([from, to, kind, edgeClass]);
    const edge = edges.get(key);
    if (edge) edge.count += count;
    else edges.set(key, { from, to, kind, class: edgeClass, count });
  };
  const pending: [string, string, string, EdgeClass, number][] = [];
  const outside = (other: string, from: string, to: string) => {
    fileCounts.set(other, (fileCounts.get(other) ?? 0) + 1);
    return [from, to] as const;
  };
  store.readCheckpoint?.();
  for (const row of db
    .prepare(
      // A target in another file is counted per file, not per declaration.
      `SELECT l.source AS source,CASE WHEN t.file=:path THEN t.id END AS target,
         t.file AS file,l.kind AS kind,'resolved' AS class,count(*) AS n
       FROM graph_links l JOIN graph_symbols t ON t.id=l.target
       WHERE l.file=:path AND l.kind<>'${STRUCTURE}' GROUP BY l.source,2,t.file,l.kind
       UNION ALL
       SELECT l.source,t.id,t.file,l.kind,'all-of',count(*) FROM graph_links l
       JOIN graph_candidates c ON c.link=l.id JOIN graph_symbols t ON t.id=c.symbol
       WHERE l.file=:path AND +l.target IS NULL AND +l.resolution='resolved' AND l.kind<>'${STRUCTURE}'
       GROUP BY l.source,t.id,l.kind`,
    )
    .iterate({ path })) {
    const from = local(row.source as string | null),
      target = row.file as string;
    const [a, b] =
      target === path
        ? [from, local(row.target as string)]
        : outside(target, from, "file:" + target);
    pending.push([
      a,
      b,
      row.kind as string,
      row.class as EdgeClass,
      Number(row.n),
    ]);
  }
  // Links into this file: the files with the most are read one by one; any
  // number of others are counted together, per declaration, in SQL.
  const incoming = `FROM graph_symbols t JOIN graph_links l ON ${linkEnd("l.target", "t.id")}
    WHERE t.file=:path AND l.file<>:path AND l.kind<>'${STRUCTURE}'`;
  const incomingAllOf = `FROM graph_symbols t JOIN graph_candidates c ON c.symbol=t.id
    JOIN graph_links l ON l.id=c.link
    WHERE t.file=:path AND l.file<>:path AND l.kind<>'${STRUCTURE}'`;
  store.readCheckpoint?.();
  // The busiest files, and (in the same read) how many files link in.
  const busiestRows = db
    .prepare(
      `SELECT file,sum(n) AS n,count(*) OVER () AS files FROM
       (SELECT l.file AS file,count(*) AS n ${incoming} GROUP BY l.file
        UNION ALL SELECT l.file,count(*) ${incomingAllOf} GROUP BY l.file)
       GROUP BY file ORDER BY n DESC,file LIMIT ${FILE_LIMIT}`,
    )
    .all({ path });
  const busiest = busiestRows.map((row) => row.file as string);
  const incomingFiles = Number(busiestRows[0]?.files ?? 0);
  const top = JSON.stringify(busiest);
  const fromTop = "l.file IN (SELECT value FROM json_each(:top))";
  store.readCheckpoint?.();
  for (const row of db
    .prepare(
      `SELECT l.file AS file,t.id AS target,l.kind AS kind,'resolved' AS class,count(*) AS n
       ${incoming} AND ${fromTop} GROUP BY l.file,t.id,l.kind
       UNION ALL SELECT l.file,t.id,l.kind,'all-of',count(*)
       ${incomingAllOf} AND ${fromTop} GROUP BY l.file,t.id,l.kind
       UNION ALL SELECT NULL,t.id,l.kind,'resolved',count(*)
       ${incoming} AND NOT ${fromTop} GROUP BY t.id,l.kind
       UNION ALL SELECT NULL,t.id,l.kind,'all-of',count(*)
       ${incomingAllOf} AND NOT ${fromTop} GROUP BY t.id,l.kind`,
    )
    .iterate({ path, top })) {
    const source = row.file as string | null;
    const [a, b] =
      source === null
        ? [OTHERS, local(row.target as string)]
        : outside(source, "file:" + source, local(row.target as string));
    pending.push([
      a,
      b,
      row.kind as string,
      row.class as EdgeClass,
      Number(row.n),
    ]);
  }
  // The files with the most links are shown; the rest share one node.
  const files = [...fileCounts]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, FILE_LIMIT)
    .map(([other]) => other);
  const shownFiles = new Set(files.map((other) => "file:" + other));
  const fileNode = (id: string) =>
    id.startsWith("file:") && !shownFiles.has(id) ? OTHERS : id;
  for (const [a, b, kind, edgeClass, n] of pending)
    add(fileNode(a), fileNode(b), kind, edgeClass, n);
  store.readCheckpoint?.();
  const openRows = db
    .prepare(
      `SELECT l.source AS node,l.kind AS kind,
        CASE WHEN l.resolution='unresolved' THEN 'unresolved' ELSE 'library' END AS resolution,
        count(*) AS n FROM graph_links l
       WHERE l.file=? AND l.kind<>'${STRUCTURE}' AND +l.target IS NULL
         AND NOT EXISTS (SELECT 1 FROM graph_candidates c WHERE c.link=l.id)
       GROUP BY node,kind,resolution`,
    )
    .all(path);
  return {
    path,
    exists: !!file,
    module: (file?.module as string | undefined) ?? null,
    status: (file?.status as string | undefined) ?? null,
    symbols,
    page: current,
    more,
    files: files.map((other) => ({ id: "file:" + other, path: other })),
    // Files linked either way beyond those shown (in, out, or both).
    otherFiles: Math.max(
      fileCounts.size - files.length,
      Number(incomingFiles) -
        busiest.filter((f) => shownFiles.has("file:" + f)).length,
    ),
    edges: [...edges.values()],
    open: openCounts(openRows, (id) => local(id || null)),
  };
}
