// SPDX-License-Identifier: MIT
// One node of Studio's code graph in detail: its links in and out counted by
// kind and class, its note, and its stored source.
import { shownName } from "../shared/symbol-names.js";
import { sourceDigestOf } from "../architecture/code-links-fingerprint.js";
import { isProblemScope, type ProblemScope } from "../shared/graph-problems.js";
import { canSuggestSelector } from "../shared/selector-suggestions.js";
import { linesOfWords, wordsOf } from "../shared/line-words.js";
import { lineOf } from "../shared/lines.js";
import { matchRank, plainText, searchWords } from "../shared/search-match.js";
import { placedSymbols } from "../graph/symbol-places.js";
import { nearMatches, selectSymbols } from "../graph/command-queries-select.js";
import { queryView } from "../graph/command-queries-view.js";
import { codeLines } from "../graph/symbol-code.js";
import type { GraphSymbol } from "../graph/types.js";
import type { SqliteGraphStore } from "../graph/store.js";
import * as graphStore from "../graph/store.js";
import { checkedPath } from "../graph/store-folders.js";
import type { FileFilter, SearchPath } from "../graph/store-search.js";
import type { NodeRef } from "../graph/store-view.js";
import {
  fileSource,
  type GraphSource,
  sourceContext,
  type SourceContext,
  sourceLines,
  type SourceCache,
} from "./code-graph.js";
import { knownCallers } from "../graph/known-callers.js";

export interface NodeDetail {
  node: NodeRef;
  exists: boolean;
  name: string;
  kind: string;
  file: string;
  module: string | null;
  status: string | null;
  /** First recorded problem for a failed or partially indexed file. */
  diagnostic?: string;
  /** What the graph leaves out of the file on purpose. */
  leftOut?: string;
  /** The reported line and its neighbours from the indexed file. */
  problemSource?: SourceContext;
  /** Adjacent failed or partial files in project path order. */
  previousProblem?: string;
  nextProblem?: string;
  line: number | null;
  /** The declaration's own documentation, when its language module records one. */
  note: string | null;
  /** Calls in a declaration whose targets the callers the project shows hand
   * over, with what is known: the first of them. */
  handedOver?: { line: number; name: string; known: string }[];
  /** Included only when the caller asks for a declaration with its source. */
  source?: SymbolSource;
}
export interface SymbolSource {
  id: string;
  /** What a link to it says it is about (`sourceDigest`), where it is read
   * by itself. */
  digest?: string;
  file: string;
  line: number;
  endLine: number;
  /** The declaration's source lines from the stored snapshot (capped). */
  text: string;
  truncated: boolean;
  /** Those of its lines whose words another line of the file has too, in the
   * file as it was indexed. */
  repeated?: number[];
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
export type SearchScope =
  | GraphSearchScope
  | "declarations"
  | "suggestions"
  /** The best few files and declarations, for the search over everything. */
  | "everywhere";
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
  /** The text is its name with the path to it, as its language writes it. */
  placed?: true;
  /** Nothing is called what was typed: this is called nearly so. */
  similar?: true;
  /** Excerpt from the first diagnostic in problem results. */
  diagnosticExcerpt?: string;
  /** Set on the last hit of a limited group, e.g. the last file in All. */
  moreMatches?: true;
}

const SOURCE_LINES = 400,
  SEARCH_LIMIT = 40;

const noteOf = (data: unknown): string | null =>
  data &&
  typeof data === "object" &&
  typeof (data as { doc?: unknown }).doc === "string"
    ? (data as { doc: string }).doc
    : null;

const HANDED_OVER = 5;
function handedOver(
  store: SqliteGraphStore,
  id: string,
  lineAt: (offset: number) => number,
): Pick<NodeDetail, "handedOver"> {
  const found = graphStore
    .outgoing(store, id, "calls")
    .flatMap(({ data, range, targetName }) => {
      const known = knownCallers(data);
      return known ? [{ start: range.start, name: targetName, known }] : [];
    })
    .sort((a, b) => a.start - b.start)
    .slice(0, HANDED_OVER)
    .map(({ start, ...call }) => ({ line: lineAt(start), ...call }));
  return found.length ? { handedOver: found } : {};
}

export function nodeDetail(
  store: SqliteGraphStore,
  node: NodeRef,
  includeSource = false,
  cache?: SourceCache,
): NodeDetail {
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
      };
    const file = fileSource(store, symbol.file, cache);
    const line = declarationLine(file, symbol.range.start);
    return {
      node,
      exists: true,
      name: symbol.name,
      kind: symbol.kind,
      file: symbol.file,
      module: symbol.module,
      status: symbol.status,
      line,
      ...(includeSource ? { source: excerpt(symbol, file) } : {}),
      note: noteOf(symbol.data),
      ...handedOver(store, symbol.id, (offset) =>
        declarationLine(file, offset),
      ),
    };
  }
  const path = checkedPath(node.path);
  const file = graphStore.fileState(store, path);
  const module = file?.module ?? null;
  return {
    node,
    exists: !!file,
    name: path.slice(path.lastIndexOf("/") + 1),
    kind: "file",
    file: path,
    module,
    status: file?.status ?? null,
    ...(typeof file?.diagnostic === "string" && {
      diagnostic: file.diagnostic,
      ...(includeSource &&
        typeof file.diagnosticStart === "number" &&
        problemSource(fileSource(store, path, cache), file.diagnosticStart)),
    }),
    ...(file?.leftOut && { leftOut: file.leftOut }),
    ...((file?.status === "failed" || file?.status === "partial") &&
      problemNeighbours(store, path)),
    line: null,
    note: graphStore.fileNote(store, path),
  };
}

function problemSource(file: GraphSource, offset: number) {
  const context = sourceContext(file, offset);
  return context && { problemSource: context };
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
  const beside = graphStore.findSymbols(store, { file: symbol.file });
  return {
    ...excerpt(symbol, file),
    digest: sourceDigestOf(symbol, file.text, beside),
  };
}

function declarationLine(file: GraphSource, offset: number) {
  return lineOf(sourceLines(file, offset), offset);
}

function excerpt(symbol: GraphSymbol, file: GraphSource): SymbolSource {
  const { first: line, last: endLine } = codeLines(
    symbol,
    (offset) => declarationLine(file, offset),
    SOURCE_LINES,
  );
  const start = file.starts[line - 1]!;
  const end = file.starts[Math.min(endLine, line + SOURCE_LINES - 1)];
  const text = file.text.slice(start, end).replace(/\r?\n$/, ""),
    words = text.split("\n").map(wordsOf),
    having = linesOfWords(file.text.split("\n"), words),
    repeated = words.flatMap((one, i) =>
      one && having.get(one)!.length > 1 ? [line + i] : [],
    );
  return {
    id: symbol.id,
    file: symbol.file,
    line,
    endLine,
    text,
    truncated: endLine - line >= SOURCE_LINES,
    ...(repeated.length ? { repeated } : {}),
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
    return fileHits(store, text.trim(), SEARCH_LIMIT, { problems: scope });
  if (!text.trim()) return [];
  if (scope === "selector") return selected(store, text);
  if (scope === "suggestions") return similar(store, text);
  if (scope === "everywhere")
    return bestHits(store, text.trim(), checkedPath(path));
  if (scope === "files") return fileHits(store, text, SEARCH_LIMIT);
  if (scope === "folder-files")
    return fileHits(store, text, SEARCH_LIMIT, { folder: path });
  if (scope === "notes") return noteHits(store, text, path);
  const within =
    scope === "this-file"
      ? { file: path }
      : scope === "this-folder"
        ? graphStore.folderSearch(store, path)
        : path;
  const names = matchingNames(store, text, within);
  if (scope === "names") return [...names.values()];
  return [
    ...(scope === "all" ? fileHits(store, text, SEARCH_LIMIT / 4) : []),
    ...names.values(),
    ...noteHits(store, text, within, names),
  ];
}

/** What a pasted text names by itself: a declaration's ID, a place in a file
 * (`path:line`, `path:line:column`), or its name with the way to it. */
const selected = (store: SqliteGraphStore, text: string) =>
  locatedHits(
    selectSymbols(store, queryView(store, SEARCH_LIMIT), text, SEARCH_LIMIT),
  );
/** What is called nearly so, where nothing has that name. */
const similar = (store: SqliteGraphStore, text: string) =>
  locatedHits(nearMatches(store, queryView(store, SEARCH_LIMIT), text));

function locatedHits(matches: ReturnType<typeof selectSymbols>): SearchHit[] {
  const hits: SearchHit[] = matches.slice(0, SEARCH_LIMIT).map((s) => ({
    node: { type: "symbol", id: s.id },
    name: shownName(s),
    kind: s.kind,
    file: s.file,
    at: `${s.file}:${s.line}:${s.column}`,
  }));
  if (matches.length > hits.length) hits.at(-1)!.moreMatches = true;
  return hits;
}

/** What an ID or a place names, and nothing else: no other name holds one. Of
 * a file the end of its path will do; where nothing is declared in that place,
 * it is the file. */
function pastedHits(store: SqliteGraphStore, text: string): SearchHit[] {
  if (text.startsWith("symbol:")) return selected(store, text);
  // There is no line 0, nor a column.
  const [, path, place] = /^(.+?)((?::[1-9]\d{0,8}){1,2})$/.exec(text) ?? [];
  if (path === undefined) return [];
  const files = graphStore
    .matchingFiles(store, path, FILES_RANKED)
    .filter((file) => file.path === path || file.path.endsWith("/" + path))
    .slice(0, FILES_FOUND);
  return files.flatMap(({ path }) => {
    const there = selected(store, path + place);
    return there.length ? there : [fileHit(path)];
  });
}
const fileHit = (path: string): SearchHit => ({
  node: { type: "file", path },
  name: path,
  kind: "file",
  file: path,
});

/** The first of `nameTiers`, which are looked up and not searched for: the
 * whole name, the whole identity, the beginning of the name. */
const NAME_BEGINNINGS = 3;
const FILES_RANKED = 500,
  FILES_FOUND = 10;

/** Declarations by a name with its path (`de::Deserializer`,
 * `QuoteLine.sku`, `QuoteLine sku`), as graph commands find them; with
 * nothing after the last dot, what has that name and what it holds; else,
 * while it is still being typed or in other letters, those whose shown name
 * holds it. */
function placedHits(
  store: SqliteGraphStore,
  typed: string,
  within: SearchPath,
): SearchHit[] {
  const text = typed.replace(/\s+/g, ".");
  const [, holder = "", own] = /^(.*?)(?:\.|::)([^.:]*)$/.exec(text) ?? [];
  if (own === undefined) return [];
  const hit = (s: GraphSymbol): SearchHit => ({
    node: { type: "symbol", id: s.id },
    name: shownName(s),
    kind: s.kind,
    file: s.file,
    placed: true,
  });
  if (!own) {
    const holders = selectSymbols(
      store,
      queryView(store, FILES_FOUND),
      holder,
      FILES_FOUND,
    ).slice(0, FILES_FOUND);
    return holders.flatMap((s) => [
      hit(s),
      ...graphStore
        .findSymbols(store, { file: s.file })
        .filter(({ identity }) => identity.startsWith(s.identity + "."))
        .slice(0, SEARCH_LIMIT)
        .map(hit),
    ]);
  }
  const placed = placedSymbols(store, text, FILES_FOUND);
  if (placed.length) return placed.slice(0, FILES_FOUND).map(hit);
  if (/\s/.test(typed)) return [];
  const dotted = (name: string) => plainText(name).replaceAll("::", ".");
  return [...matchingNames(store, own, within).values()].filter(({ name }) =>
    dotted(name).includes(dotted(text)),
  );
}

/** Files whose path holds every word, the best first, then declarations by
 * name (`place order` finds `placeOrder` and `PLACE_ORDER`), and by their
 * notes when there are few of either. After a miss, what is called nearly so. */
function bestHits(
  store: SqliteGraphStore,
  typed: string,
  /** Only in this folder, or this file; all of the project without it. */
  under: string,
): SearchHit[] {
  const isIn = (path: string) =>
    !under || path === under || path.startsWith(under + "/");
  if (!canSuggestSelector(typed))
    return pastedHits(store, typed)
      .filter(({ file }) => isIn(file))
      .map((hit) => ({ ...hit, placed: true }));
  const words = searchWords(typed);
  if (!words.length) return [];
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
  const isFile = !!under && !!graphStore.fileState(store, under);
  const within: SearchPath = !under
    ? ""
    : isFile
      ? { file: under }
      : graphStore.folderSearch(store, under);
  const files = (
    isFile
      ? []
      : graphStore.matchingFiles(
          store,
          longest,
          FILES_RANKED,
          under ? { folder: under } : undefined,
        )
  )
    .flatMap(({ path }) => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const rank = matchRank(words, { names: [name, path], path });
      return rank === null ? [] : [{ rank, path }];
    })
    .sort((a, b) => a.rank - b.rank || a.path.length - b.path.length)
    .slice(0, FILES_FOUND)
    .map(({ path }) => fileHit(path));
  const text = typed.replace(/\s+/g, "");
  const first = text[0]!;
  const names = matchingNames(store, text, within, [
    (first === first.toUpperCase()
      ? first.toLowerCase()
      : first.toUpperCase()) + text.slice(1),
  ]);
  if (words.length > 1)
    for (const [id, hit] of matchingNames(store, words.join("_"), within))
      if (!names.has(id)) names.set(id, hit);
  for (const hit of placedHits(store, typed, within))
    if (hit.node.type === "symbol" && isIn(hit.file))
      names.set(hit.node.id, hit);
  // A file's own entry is the file, which is there already.
  for (const [id, { kind, name, file }] of names)
    if (kind === "file" || name === file) names.delete(id);
  const found = [...files, ...names.values()];
  if (found.length >= FILES_FOUND) return found;
  const all = [...found, ...noteHits(store, words.join(" "), within, names)];
  return all.length
    ? all
    : similar(store, typed)
        .filter(({ file }) => isIn(file))
        .map((hit) => ({ ...hit, similar: true }));
}

function matchingNames(
  store: SqliteGraphStore,
  text: string,
  path: SearchPath,
  /** Other spellings, looked up whole and as a beginning, before the rest. */
  spellings: readonly string[] = [],
) {
  const found = new Map<string, SearchHit>();
  for (const spelling of spellings) {
    let tiers = 0;
    for (const tier of graphStore.nameTiers(
      store,
      spelling,
      SEARCH_LIMIT / 4,
      path,
    )) {
      for (const { id, ...label } of graphStore.declarationLabels(store, tier))
        found.set(id, { node: { type: "symbol", id }, ...label });
      if (++tiers === NAME_BEGINNINGS) break;
    }
  }
  // Look one ID ahead in each tier. Keep that ID out of the detail query
  // so it cannot displace a visible result when SQLite orders by ID.
  for (const tier of graphStore.nameTiers(
    store,
    text,
    SEARCH_LIMIT + 1,
    path,
  )) {
    const ids = tier.slice(0, SEARCH_LIMIT).filter((id) => !found.has(id));
    const more =
      tier.length > SEARCH_LIMIT || found.size + ids.length > SEARCH_LIMIT;
    if (ids.length && found.size < SEARCH_LIMIT)
      for (const { id, ...label } of graphStore.declarationLabels(store, ids)) {
        if (found.size >= SEARCH_LIMIT) break;
        found.set(id, { node: { type: "symbol", id }, ...label });
      }
    if (more) {
      [...found.values()].at(-1)!.moreMatches = true;
      break;
    }
  }
  return found;
}

/** The problems before and after the current one, past any search cutoff. */
function problemNeighbours(store: SqliteGraphStore, path: string) {
  const { previous, next } = graphStore.adjacentProblems(store, path);
  return {
    ...(previous !== null && { previousProblem: previous }),
    ...(next !== null && { nextProblem: next }),
  };
}

function fileHits(
  store: SqliteGraphStore,
  text: string,
  limit: number,
  filter?: FileFilter,
) {
  const files = graphStore.matchingFiles(store, text, limit + 1, filter);
  const exactPath = filter?.problems === "messages" ? undefined : text;
  // Keep the extra row out of length ranking. An exact path always
  // competes, even when it was found beyond the scanned page.
  const hits = files
    .filter((file, i) => i < limit || file.path === exactPath)
    .map(
      ({ path, status, excerpt }): SearchHit => ({
        node: { type: "file", path },
        name: path,
        kind: "file",
        file: path,
        ...((status === "failed" || status === "partial") && {
          problem: status,
        }),
        ...(excerpt !== undefined && { diagnosticExcerpt: excerpt }),
      }),
    )
    .sort((a, b) => {
      const exact = Number(b.name === exactPath) - Number(a.name === exactPath);
      // Keep the problem list in path order after any exact match.
      if (exact || filter?.problems) return exact;
      return a.name.length - b.name.length || a.name.localeCompare(b.name);
    });
  if (files.length > limit) hits[limit - 1]!.moreMatches = true;
  return hits.slice(0, limit);
}

function noteHits(
  store: SqliteGraphStore,
  text: string,
  path: SearchPath,
  names?: ReadonlyMap<string, SearchHit>,
) {
  const shown = names ? [...names.keys()] : [];
  const limit = SEARCH_LIMIT / 2;
  const rows = graphStore.matchingNotes(store, text, limit + 1, shown, path);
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
