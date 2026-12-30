// SPDX-License-Identifier: MIT
// Studio's code graph reads. The stored graph is shown one level at a time:
// the folders and files directly inside a folder (code-graph-folders.ts), or
// the declarations of one file (here). Links between the shown nodes are
// counted, never listed; a file's level reads only that file's own links.
import { FILE_ITSELF } from "../shared/code-ties.js";
import { FILE_PAGE_SIZE } from "../shared/graph-pages.js";
import { extendLineStarts, lineOf } from "../shared/lines.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import { checkedPath } from "../graph/store-folders.js";
import type {
  EdgeClass,
  FileDeclaration,
  OpenClass,
} from "../graph/store-view.js";

/** Links whose target cannot be known, or that only reach a library outside
 * the project, are counted per node in `open` instead. */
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
  resolution: OpenClass;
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

export const MORE = "@more";
const OTHERS = "@others";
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

function openCounts(
  links: ReturnType<typeof graphStore.openLinksOfFile>,
  node: (id: string | null) => string,
): OpenCount[] {
  const counts = new Map<string, OpenCount>();
  for (const link of links) {
    const item = {
      node: node(link.source),
      kind: link.kind,
      resolution: link.class,
      count: link.count,
    };
    const key = JSON.stringify([item.node, item.kind, item.resolution]);
    const seen = counts.get(key);
    if (seen) seen.count += item.count;
    else counts.set(key, item);
  }
  return [...counts.values()];
}

interface Declaration extends Omit<FileDeclaration, "doc"> {
  note: string | null;
}

export interface GraphSource {
  path: string;
  text: string;
  /** Of that text; empty where the file is not in the graph. */
  hash: string;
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
  const { text, hash } = graphStore.fileSnapshot(store, path) ?? {
    text: "",
    hash: "",
  };
  const file = { path, text, hash, starts: [0], complete: false };
  if (cache) cache.file = file;
  return file;
}

/** A direct jump needs only a prefix. The file view indexes every line. */
export function sourceLines(file: GraphSource, through = file.text.length) {
  if (!file.complete)
    file.complete = extendLineStarts(file.text, file.starts, through);
  return file.starts;
}

/** The code around a line, as it was indexed. */
export interface CodeLines {
  file: string;
  line: number;
  firstLine: number;
  lines: string[];
}
const AROUND = 40;
export function linesAround(
  store: SqliteGraphStore,
  path: string,
  line: number,
  cache?: SourceCache,
): CodeLines | null {
  const file = fileSource(store, path, cache);
  const starts = sourceLines(file);
  if (!file.text || line > starts.length) return null;
  const firstLine = Math.max(1, line - AROUND);
  const text = file.text.slice(starts[firstLine - 1], starts[line + AROUND]);
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  return { file: path, line, firstLine, lines };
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

/** A file's declarations as the page draws them: the outer ones, with how many
 * are folded into each, and for each declaration the one it is folded into
 * (`FILE_ITSELF` for none). They come by their place, the outer first. */
export function foldDeclarations<
  D extends Pick<FileDeclaration, "id" | "kind" | "start" | "end" | "scoped">,
>(declarations: readonly D[]) {
  const owner = new Map<string, string>();
  const folded = new Map<string, number>();
  const visible: D[] = [];
  const enclosing: D[] = [];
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
  return { owner, folded, visible };
}
/** What a file's drawing has for a declaration: a field or a local is folded
 * into the one that holds it. Null where it is no longer there. */
export function drawnIn(
  store: SqliteGraphStore,
  id: string,
): { id: string | null } {
  const symbol = graphStore.getSymbol(store, id);
  if (!symbol) return { id: null };
  const { owner } = foldDeclarations(
    graphStore.fileDeclarations(store, symbol.file).sort(byPlace),
  );
  return { id: owner.get(id) ?? null };
}
/** The order that folding needs. */
export const byPlace = (
  a: { start: number; end: number },
  b: { start: number; end: number },
) => a.start - b.start || b.end - a.end;

/** Fold before paging. A nested declaration follows its owner, including
 * when search opens it directly or an edge leads to a different page. */
function declarationPage(
  declarations: Declaration[],
  starts: number[],
  page: number,
  anchor: string,
) {
  const { owner, folded, visible } = foldDeclarations(declarations);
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
  const file = graphStore.fileState(store, path);
  const starts = sourceLines(fileSource(store, path, cache));
  const declarations = graphStore
    .fileDeclarations(store, path)
    .map(
      ({ doc, ...d }): Declaration => ({
        ...d,
        note: doc?.split("\n")[0]?.slice(0, 240) ?? null,
      }),
    )
    .sort(byPlace);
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
  // A target in another file is counted per file, not per declaration.
  for (const link of graphStore.linksFromFile(store, path)) {
    const from = local(link.source);
    const [a, b] =
      link.file === path
        ? [from, local(link.target)]
        : outside(link.file, from, "file:" + link.file);
    pending.push([a, b, link.kind, link.class, link.count]);
  }
  // Links into this file: the files with the most are read one by one; any
  // number of others are counted together, per declaration.
  const { busiest, total } = graphStore.filesLinkingTo(store, path, FILE_LIMIT);
  for (const link of graphStore.linksIntoFile(store, path, busiest)) {
    const to = local(link.target);
    const [a, b] =
      link.file === null
        ? [OTHERS, to]
        : outside(link.file, "file:" + link.file, to);
    pending.push([a, b, link.kind, link.class, link.count]);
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
  return {
    path,
    exists: !!file,
    module: file?.module ?? null,
    status: file?.status ?? null,
    symbols,
    page: current,
    more,
    files: files.map((other) => ({ id: "file:" + other, path: other })),
    // Files linked either way beyond those shown (in, out, or both).
    otherFiles: Math.max(
      fileCounts.size - files.length,
      total - busiest.filter((f) => shownFiles.has("file:" + f)).length,
    ),
    edges: [...edges.values()],
    open: openCounts(graphStore.openLinksOfFile(store, path), local),
  };
}
