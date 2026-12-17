// SPDX-License-Identifier: MIT
// One node of Studio's code graph in detail: its links in and out counted by
// kind and class, its note, and its stored source. Every count is an indexed
// SQL aggregate of the node's own links.
import { isProblemScope, type ProblemScope } from "../shared/graph-problems.js";
import { lineOf } from "../shared/lines.js";
import { nearMatches, selectSymbols } from "../graph/command-queries-select.js";
import { queryView } from "../graph/command-queries-view.js";
import type { GraphSymbol } from "../graph/types.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import { problemStatus } from "../graph/store-schema.js";
import {
  fileRows,
  folderSearch,
  nameTiers,
  noteRows,
  searchExcerpt,
  type FileFilter,
  type SearchPath,
} from "./code-graph-search.js";
import {
  checkedPath,
  FILE_SYMBOL,
  fileSummary,
  fileSource,
  type GraphSource,
  sourceLines,
  type SourceCache,
  STRUCTURE,
} from "./code-graph.js";
import { linkHints, type LinkHints } from "./code-graph-hints.js";

export type NodeRef =
  | { type: "symbol"; id: string }
  | { type: "file"; path: string };
export type LinkClass = "resolved" | "all-of" | "unresolved" | "library";
export interface FanCount {
  direction: "in" | "out";
  kind: string;
  class: LinkClass;
  count: number;
}
export interface NodeDetail extends LinkHints {
  node: NodeRef;
  exists: boolean;
  name: string;
  kind: string;
  file: string;
  module: string | null;
  status: string | null;
  /** First recorded problem for a failed or partially indexed file. */
  diagnostic?: string;
  /** The reported line and its neighbours from the indexed file. */
  problemSource?: { line: number; firstLine: number; lines: string[] };
  /** Adjacent failed or partial files in project path order. */
  previousProblem?: string;
  nextProblem?: string;
  line: number | null;
  /** The declaration's own documentation, when its language module records one. */
  note: string | null;
  fan: FanCount[];
  /** No links in or out (structure aside). */
  isolated: boolean;
  /** Included only when the caller asks for a declaration with its source. */
  source?: SymbolSource;
}
export interface SymbolSource {
  id: string;
  file: string;
  line: number;
  endLine: number;
  /** The declaration's source lines from the stored snapshot (capped). */
  text: string;
  truncated: boolean;
}
export type GraphSearchScope =
  | "all"
  | "this-file"
  | "this-folder"
  | "folder-files"
  | "files"
  | "names"
  | "notes"
  | "selector"
  | ProblemScope;
/** Linking code uses both declaration names and notes, without file paths. */
export type SearchScope = GraphSearchScope | "declarations" | "suggestions";
export interface SearchHit {
  node: NodeRef;
  name: string;
  kind: string;
  file: string;
  /** A short passage around the first match in a declaration note. */
  noteExcerpt?: string;
  /** Start of a selector match in the stored source. */
  at?: string;
  /** A file to open with its indexing problem selected. */
  problem?: "failed" | "partial";
  /** Excerpt from the first diagnostic in problem results. */
  diagnosticExcerpt?: string;
  /** Set on the last hit of a limited group, e.g. the last file in All. */
  moreMatches?: true;
}

const SOURCE_LINES = 400,
  PROBLEM_LINE_WIDTH = 160,
  SEARCH_LIMIT = 40;

/** How a link reaches its target, as SQL over `l`. */
const linkClass = `CASE WHEN l.target IS NOT NULL THEN 'resolved'
  WHEN l.resolution='unresolved' THEN 'unresolved'
  WHEN EXISTS (SELECT 1 FROM graph_candidates c WHERE c.link=l.id) THEN 'all-of'
  ELSE 'library' END`;

function fanRows(
  rows: Record<string, unknown>[],
  direction: FanCount["direction"],
): FanCount[] {
  return rows.map((row) => ({
    direction,
    kind: row.kind as string,
    class: row.class as LinkClass,
    count: Number(row.n),
  }));
}

const noteOf = (data: unknown): string | null =>
  data &&
  typeof data === "object" &&
  typeof (data as { doc?: unknown }).doc === "string"
    ? (data as { doc: string }).doc
    : null;

export function nodeDetail(
  store: SqliteGraphStore,
  node: NodeRef,
  includeSource = false,
  cache?: SourceCache,
): NodeDetail {
  const db = store.db;
  store.readCheckpoint?.();
  if (node.type === "symbol") {
    const symbol = graphStore.getSymbol(store, node.id);
    if (!symbol)
      return {
        node,
        exists: false,
        name: "",
        kind: "",
        file: "",
        module: null,
        status: null,
        line: null,
        note: null,
        fan: [],
        isolated: true,
      };
    const file = fileSource(store, symbol.file, cache);
    const line = declarationLine(file, symbol.range.start);
    const fan = [
      ...fanRows(
        db
          .prepare(
            `SELECT l.kind AS kind,${linkClass} AS class,count(*) AS n FROM graph_links l
             WHERE l.source=? AND l.kind<>'${STRUCTURE}' GROUP BY kind,class`,
          )
          .all(node.id),
        "out",
      ),
      ...fanRows(
        db
          .prepare(
            `SELECT kind,'resolved' AS class,count(*) AS n FROM graph_links
             WHERE target=? AND kind<>'${STRUCTURE}' GROUP BY kind
             UNION ALL
             SELECT l.kind,'all-of',count(*) FROM graph_candidates c
             JOIN graph_links l ON l.id=c.link
             WHERE c.symbol=? AND l.kind<>'${STRUCTURE}' GROUP BY l.kind`,
          )
          .all(node.id, node.id),
        "in",
      ),
    ];
    return {
      node,
      exists: true,
      name: symbol.name,
      kind: symbol.kind,
      file: symbol.file,
      module: symbol.module,
      status: symbol.status,
      line,
      ...(includeSource ? { source: excerpt(symbol, file, line) } : {}),
      note: noteOf(symbol.data),
      fan,
      ...linkHints(store, node, symbol.module, fan, (offset) =>
        declarationLine(file, offset),
      ),
      isolated: fan.length === 0,
    };
  }
  const path = checkedPath(node.path);
  const file = fileSummary(store, path);
  const module = (file?.module as string | undefined) ?? null;
  const note = db
    .prepare(
      `SELECT json_extract(body,'$.data.doc') AS doc FROM graph_symbols
       WHERE file=? AND ${FILE_SYMBOL} LIMIT 1`,
    )
    .get(path);
  const fan = [
    ...fanRows(
      db
        .prepare(
          `SELECT l.kind AS kind,${linkClass} AS class,count(*) AS n FROM graph_links l
           LEFT JOIN graph_symbols t ON t.id=l.target
           WHERE l.file=? AND l.kind<>'${STRUCTURE}' AND (t.file IS NULL OR t.file<>?)
           GROUP BY l.kind,class`,
        )
        .all(path, path),
      "out",
    ),
    ...fanRows(
      db
        .prepare(
          `SELECT l.kind AS kind,'resolved' AS class,count(*) AS n FROM graph_symbols t
           JOIN graph_links l ON l.target=t.id
           WHERE t.file=? AND l.file<>? AND l.kind<>'${STRUCTURE}' GROUP BY l.kind
           UNION ALL
           SELECT l.kind,'all-of',count(DISTINCT l.id) FROM graph_symbols t
           JOIN graph_candidates c ON c.symbol=t.id JOIN graph_links l ON l.id=c.link
           WHERE t.file=? AND l.file<>? AND l.kind<>'${STRUCTURE}' GROUP BY l.kind`,
        )
        .all(path, path, path, path),
      "in",
    ),
  ];
  return {
    node,
    exists: !!file,
    name: path.slice(path.lastIndexOf("/") + 1),
    kind: "file",
    file: path,
    module,
    status: (file?.status as string | undefined) ?? null,
    ...(typeof file?.diagnostic === "string" && {
      diagnostic: file.diagnostic,
      ...(includeSource &&
        typeof file.diagnosticStart === "number" &&
        problemSource(fileSource(store, path, cache), file.diagnosticStart)),
    }),
    ...((file?.status === "failed" || file?.status === "partial") &&
      adjacentProblems(store, path)),
    line: null,
    note: (note?.doc as string | undefined) ?? null,
    fan,
    ...linkHints(store, node, module, fan, (offset) =>
      declarationLine(fileSource(store, path, cache), offset),
    ),
    isolated: fan.length === 0,
  };
}

/** Keep the reported position in view even on a long line or at EOF. */
function problemSource(file: GraphSource, offset: number) {
  const { text, starts } = file;
  if (!Number.isInteger(offset) || offset < 0 || offset > text.length) return;
  const line = declarationLine(file, offset);
  if (starts[line] !== undefined) sourceLines(file, starts[line]);
  const firstLine = Math.max(1, line - 1);
  const lines: string[] = [];
  for (let i = firstLine - 1; i <= line && i < starts.length; i++) {
    const start = starts[i]!;
    let end = starts[i + 1] === undefined ? text.length : starts[i + 1]! - 1;
    if (text[end - 1] === "\r") end--;
    const from =
      i === line - 1
        ? Math.max(
            start,
            Math.min(offset - PROBLEM_LINE_WIDTH / 2, end - PROBLEM_LINE_WIDTH),
          )
        : start;
    const to = Math.min(end, from + PROBLEM_LINE_WIDTH);
    const part = text
      .slice(from, to)
      .replace(/^\p{Surrogate}|\p{Surrogate}$/gu, "");
    lines.push((from > start ? "…" : "") + part + (to < end ? "…" : ""));
  }
  return { problemSource: { line, firstLine, lines } };
}

/** One declaration's stored source and location. */
export function symbolSource(
  store: SqliteGraphStore,
  id: string,
  cache?: SourceCache,
): SymbolSource | null {
  const symbol = graphStore.getSymbol(store, id);
  if (!symbol) return null;
  const file = fileSource(store, symbol.file, cache);
  return excerpt(symbol, file, declarationLine(file, symbol.range.start));
}

function declarationLine(file: GraphSource, offset: number) {
  return lineOf(sourceLines(file, offset), offset);
}

function excerpt(
  symbol: GraphSymbol,
  file: GraphSource,
  line: number,
): SymbolSource {
  // The range ends just past the declaration, even when the excerpt is capped.
  const endLine = declarationLine(
    file,
    Math.max(symbol.range.start, symbol.range.end - 1),
  );
  const start = file.starts[line - 1]!;
  const end = file.starts[Math.min(endLine, line + SOURCE_LINES - 1)];
  return {
    id: symbol.id,
    file: symbol.file,
    line,
    endLine,
    text: file.text.slice(start, end).replace(/\r?\n$/, ""),
    truncated: endLine - line >= SOURCE_LINES,
  };
}

/** Search only the requested index. In the combined view a name match
 * takes precedence over a note on that same declaration. */
export function searchNodes(
  store: SqliteGraphStore,
  text: string,
  scope: SearchScope = "all",
  path = "",
): SearchHit[] {
  if (isProblemScope(scope))
    return matchingFiles(store, text.trim(), SEARCH_LIMIT, { problems: scope });
  if (!text.trim()) return [];
  if (scope === "selector" || scope === "suggestions") {
    const view = queryView(store, SEARCH_LIMIT);
    const matches =
      scope === "suggestions"
        ? nearMatches(store, view, text)
        : selectSymbols(store, view, text, SEARCH_LIMIT);
    const hits: SearchHit[] = matches.slice(0, SEARCH_LIMIT).map((s) => ({
      node: { type: "symbol", id: s.id },
      name: s.identity || s.name,
      kind: s.kind,
      file: s.file,
      at: `${s.file}:${s.line}:${s.column}`,
    }));
    if (matches.length > hits.length) hits.at(-1)!.moreMatches = true;
    return hits;
  }
  if (scope === "files") return matchingFiles(store, text, SEARCH_LIMIT);
  if (scope === "folder-files")
    return matchingFiles(store, text, SEARCH_LIMIT, { folder: path });
  if (scope === "notes") return matchingNotes(store, text, path);
  const within =
    scope === "this-file"
      ? { file: path }
      : scope === "this-folder"
        ? folderSearch(store, path)
        : path;
  const names = matchingNames(store, text, within);
  if (scope === "names") return [...names.values()];
  return [
    ...(scope === "all" ? matchingFiles(store, text, SEARCH_LIMIT / 4) : []),
    ...names.values(),
    ...matchingNotes(store, text, within, names),
  ];
}

function matchingNames(
  store: SqliteGraphStore,
  text: string,
  path: SearchPath,
) {
  const db = store.db;
  const found = new Map<string, SearchHit>();
  const take = (rows: Record<string, unknown>[]) => {
    for (const row of rows) {
      if (found.size >= SEARCH_LIMIT) return;
      const id = row.id as string;
      if (!found.has(id))
        found.set(id, {
          node: { type: "symbol", id },
          name: (row.identity as string | null) || (row.name as string),
          kind: row.kind as string,
          file: row.file as string,
        });
    }
  };
  // Look one ID ahead in each tier. Keep that ID out of the detail query
  // so it cannot displace a visible result when SQLite orders by ID.
  for (const tier of nameTiers(store, text, SEARCH_LIMIT + 1, path)) {
    const ids = tier.slice(0, SEARCH_LIMIT).filter((id) => !found.has(id));
    const more =
      tier.length > SEARCH_LIMIT || found.size + ids.length > SEARCH_LIMIT;
    if (ids.length && found.size < SEARCH_LIMIT)
      take(
        db
          .prepare(
            `SELECT id,name,kind,file,json_extract(body,'$.identity') AS identity
             FROM graph_symbols WHERE id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(ids)),
      );
    if (more) {
      [...found.values()].at(-1)!.moreMatches = true;
      break;
    }
  }
  return found;
}

/** Seek from the current path in either direction, past any search cutoff. */
function adjacentProblems(store: SqliteGraphStore, path: string) {
  const files = `FROM graph_files WHERE ${problemStatus}`;
  const row = store.db
    .prepare(
      `SELECT
         (SELECT path ${files} AND path<:path ORDER BY path DESC LIMIT 1) AS previousProblem,
         (SELECT path ${files} AND path>:path ORDER BY path LIMIT 1) AS nextProblem`,
    )
    .get({ path })!;
  return {
    ...(typeof row.previousProblem === "string" && {
      previousProblem: row.previousProblem,
    }),
    ...(typeof row.nextProblem === "string" && {
      nextProblem: row.nextProblem,
    }),
  };
}

function matchingFiles(
  store: SqliteGraphStore,
  text: string,
  limit: number,
  filter?: FileFilter,
) {
  const rows = fileRows(store, text, limit + 1, filter);
  const exactPath = filter?.problems === "messages" ? undefined : text;
  // Keep the extra row out of length ranking. An exact path always
  // competes, even when it was found beyond the scanned page.
  const hits = rows
    .filter((row, i) => i < limit || row.path === exactPath)
    .map((row): SearchHit => {
      const path = row.path as string;
      return {
        node: { type: "file", path },
        name: path,
        kind: "file",
        file: path,
        ...((row.status === "failed" || row.status === "partial") && {
          problem: row.status,
        }),
        ...(typeof row.passage === "string" && {
          diagnosticExcerpt: searchExcerpt(row.passage, row.matchAt as number),
        }),
      };
    })
    .sort((a, b) => {
      const exact = Number(b.name === exactPath) - Number(a.name === exactPath);
      // Keep the problem list in path order after any exact match.
      if (exact || filter?.problems) return exact;
      return a.name.length - b.name.length || a.name.localeCompare(b.name);
    });
  if (rows.length > limit) hits[limit - 1]!.moreMatches = true;
  return hits.slice(0, limit);
}

function matchingNotes(
  store: SqliteGraphStore,
  text: string,
  path: SearchPath,
  names?: ReadonlyMap<string, SearchHit>,
) {
  const shown = names ? [...names.keys()] : [];
  const limit = SEARCH_LIMIT / 2;
  const rows = noteRows(store, text, limit + 1, shown, path);
  const hits = rows.slice(0, limit).map(
    (row): SearchHit => ({
      node: { type: "symbol", id: row.id },
      name: row.name,
      kind: `${row.kind}, note mentions it`,
      noteExcerpt: row.noteExcerpt,
      file: row.file,
    }),
  );
  if (rows.length > limit) hits.at(-1)!.moreMatches = true;
  return hits;
}
