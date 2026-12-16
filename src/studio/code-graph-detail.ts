// SPDX-License-Identifier: MIT
// One node of Studio's code graph in detail: its links in and out counted by
// kind and class, its note, and its stored source. Every count is an indexed
// SQL aggregate of the node's own links.
import { lineOf } from "../shared/lines.js";
import { nearMatches, selectSymbols } from "../graph/command-queries-select.js";
import { queryView } from "../graph/command-queries-view.js";
import type { GraphSymbol } from "../graph/types.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import { problemStatus } from "../graph/store-schema.js";
import { hasNotes } from "../graph/store-notes.js";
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
  | "files"
  | "names"
  | "notes"
  | "selector"
  | "problems";
/** Linking code uses both declaration names and notes, without file paths. */
export type SearchScope = GraphSearchScope | "declarations" | "suggestions";
export interface SearchHit {
  node: NodeRef;
  name: string;
  kind: string;
  file: string;
  /** Start of a selector match in the stored source. */
  at?: string;
  /** A file to open with its indexing problem selected. */
  problem?: "failed" | "partial";
  /** Set on the last hit of a limited group, e.g. the last file in All. */
  moreMatches?: true;
}

const SOURCE_LINES = 400,
  SEARCH_LIMIT = 40;
/** Kinds searched after the others: what a declaration holds, not declares. */
const MEMBER_KINDS = [
  "parameter",
  "property",
  "field",
  "variable",
  "variant",
  "getter",
  "setter",
]
  .map((kind) => `'${kind}'`)
  .join(",");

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
): SearchHit[] {
  if (scope === "problems")
    return matchingFiles(store, text.trim(), SEARCH_LIMIT, true);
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
  if (scope === "notes") return matchingNotes(store, text);
  const names = matchingNames(store, text);
  if (scope === "names") return [...names.values()];
  return [
    ...(scope === "all" ? matchingFiles(store, text, SEARCH_LIMIT / 4) : []),
    ...names.values(),
    ...matchingNotes(store, text, names),
  ];
}

function matchingNames(store: SqliteGraphStore, text: string) {
  const db = store.db;
  // Declarations in tiers, each a bounded read that stops at the limit:
  // the exact name or identity and names starting with the text (through
  // their indexes), then names containing it anywhere (any case), first
  // among declarations that are not locals or members. No tier reads every
  // declaration to rank them.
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
  // Substring tiers scan the covering name indexes, not the declarations'
  // rows; the few found are then read in full.
  const contains = "instr(lower(name),lower(:text))>0";
  for (const read of [
    "SELECT id FROM graph_symbols WHERE name=:text LIMIT :limit",
    "SELECT id FROM graph_symbols WHERE json_extract(body,'$.identity')=:text LIMIT :limit",
    "SELECT id FROM graph_symbols WHERE name>=:text AND name<:text||char(1114111) LIMIT :limit",
    `SELECT id FROM graph_symbols INDEXED BY graph_symbol_name_kind
     WHERE ${contains} AND kind NOT IN (${MEMBER_KINDS}) LIMIT :limit`,
    `SELECT id FROM graph_symbols INDEXED BY graph_symbol_name WHERE ${contains} LIMIT :limit`,
  ]) {
    if (found.size >= SEARCH_LIMIT) break;
    store.readCheckpoint?.();
    // A first index builds the name indexes as it finishes: until then
    // the same read scans the table.
    let statement;
    try {
      statement = db.prepare(read);
    } catch (error) {
      if (!/no such index/.test(String(error))) throw error;
      statement = db.prepare(read.replace(/INDEXED BY \w+/, ""));
    }
    const ids = statement
      .all({ text, limit: SEARCH_LIMIT })
      .map((row) => row.id as string)
      .filter((id) => !found.has(id));
    if (ids.length)
      take(
        db
          .prepare(
            `SELECT id,name,kind,file,json_extract(body,'$.identity') AS identity
             FROM graph_symbols WHERE id IN (SELECT value FROM json_each(?))`,
          )
          .all(JSON.stringify(ids)),
      );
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
  problems = false,
) {
  store.readCheckpoint?.();
  // Look up the exact path by key even when the substring scan stops early.
  // UNION removes a duplicate. One extra row tells the user to filter.
  // Every file hit carries its indexing problem, if any. Only Problems
  // filters by status, so its scan can use the smaller partial index.
  const filter = problems ? ` ${problemStatus} AND` : "";
  const select = (index = "") =>
    `SELECT path,status FROM graph_files${index} WHERE${filter}`;
  const scan = `${select()} (:text='' OR instr(lower(path),lower(:text))>0)
                ORDER BY path LIMIT :limit`;
  const rows = store.db
    .prepare(
      text
        ? `${select(store.fileStatusIndex)} path=:text UNION SELECT * FROM (${scan}) ORDER BY path`
        : scan,
    )
    .all({ text, limit: limit + 1 });
  // Keep the extra row out of length ranking. An exact path always
  // competes, even when it was found beyond the scanned page.
  const hits = rows
    .filter((row, i) => i < limit || row.path === text)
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
      };
    })
    .sort((a, b) => {
      const exact = Number(b.name === text) - Number(a.name === text);
      // Keep the problem list in path order after any exact match.
      if (exact || problems) return exact;
      return a.name.length - b.name.length || a.name.localeCompare(b.name);
    });
  if (rows.length > limit) hits[limit - 1]!.moreMatches = true;
  return hits.slice(0, limit);
}

function noteRows(store: SqliteGraphStore, text: string) {
  const db = store.db;
  const limit = SEARCH_LIMIT / 2;
  store.readCheckpoint?.();
  const indexed = hasNotes(db);
  if (indexed && [...text].length >= 3)
    return db
      .prepare(
        `SELECT s.id AS id,s.name AS name,s.kind AS kind,s.file AS file
         FROM graph_notes JOIN graph_symbols s ON s.id=graph_notes.id
         WHERE graph_notes MATCH :phrase
           AND instr(lower(graph_notes.doc),lower(:text))>0 LIMIT :limit`,
      )
      .all({ text, phrase: '"' + text.replaceAll('"', '""') + '"', limit });

  // A short query has no trigram. Scan just the notes for up to one
  // page plus one. Edits can change note order, so only use this set if
  // it is complete, and restore declaration order before returning it.
  if (indexed) {
    const matches = db
      .prepare(
        `SELECT id FROM graph_notes
         WHERE instr(lower(doc),lower(?))>0 LIMIT ?`,
      )
      .all(text, limit + 1);
    if (!matches.length) return [];
    store.readCheckpoint?.();
    if (matches.length <= limit)
      return db
        .prepare(
          `SELECT id,name,kind,file FROM graph_symbols
           WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
        )
        .all(JSON.stringify(matches.map((row) => row.id)));
  }
  // Older stores and common matches scan the JSON bodies. Escape for
  // JSON before LIKE so the prefilter keeps quotes and control characters.
  const encoded = JSON.stringify(text).slice(1, -1);
  const like = "%" + encoded.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  return db
    .prepare(
      `SELECT id,name,kind,file FROM graph_symbols
       WHERE body LIKE :like ESCAPE '\\'
         AND instr(lower(json_extract(body,'$.data.doc')),lower(:text))>0 LIMIT :limit`,
    )
    .all({ text, like, limit });
}

function matchingNotes(
  store: SqliteGraphStore,
  text: string,
  names?: ReadonlyMap<string, SearchHit>,
) {
  return noteRows(store, text)
    .filter((row) => !names?.has(row.id as string))
    .map(
      (row): SearchHit => ({
        node: { type: "symbol", id: row.id as string },
        name: row.name as string,
        kind: `${row.kind as string}, note mentions it`,
        file: row.file as string,
      }),
    );
}
