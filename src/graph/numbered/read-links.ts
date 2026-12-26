// SPDX-License-Identifier: MIT
// Reads of a graph's links as decided. Until a first index finishes, every
// link is open: it is found by its file, and nothing links to a symbol.
import { LOCAL_CALLS } from "../link-kinds.js";
import type { SQLInputValue } from "node:sqlite";
import { toolchainCounts } from "../store-links.js";
import { problemStatus } from "../store-schema.js";
import { queryLimit } from "../store-symbols.js";
import type {
  GraphLibrary,
  GraphLink,
  GraphSymbol,
  Neighbourhood,
} from "../types.js";
import { heldLinksOf, needAllLinked } from "./held-links.js";
import { addedLinkKey, fileOfKey, firstKey, isAddedLink } from "./keys.js";
import {
  byId,
  decidedById,
  decidedLinks,
  inSourceOrder,
  keyList,
  linkId,
  listed,
  openLinks,
} from "./link-rows.js";
import {
  fileKeys,
  pathsOf,
  read,
  readEach,
  rowArrays,
  selectSymbols,
  symbolAt,
  wordOf,
  wordsOf,
  type Rows,
} from "./read.js";
import { fileNumber, statement, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

/** The open links of every file, or of those `keep` takes. */
function openByFile(
  store: NumberedStore,
  rows: Rows,
  keep: (link: GraphLink) => boolean = () => true,
  paths: Iterable<string> = pathsOf(store, rows),
): GraphLink[] {
  const found: GraphLink[] = [];
  for (const path of paths)
    for (const link of openLinks(store, rows, path))
      if (keep(link)) found.push(link);
  return found.sort(byId);
}
/** The open links written in a symbol, of `kinds` where given. */
const openFrom = (
  store: NumberedStore,
  rows: Rows,
  id: string,
  kinds?: readonly string[],
): GraphLink[] => {
  const [symbol] = selectSymbols(store, rows, "s.id=?", [
    symbolAt(store, rows, id) ?? null,
  ]);
  return symbol
    ? openByFile(
        store,
        rows,
        (link) => link.sourceId === id && (!kinds || kinds.includes(link.kind)),
        [symbol.file],
      )
    : [];
};
/** Source order, for open links; those of the store sort in SQL. */
const placed = (links: GraphLink[], limit?: number): GraphLink[] =>
  links
    .sort((a, b) => a.range.start - b.range.start || byId(a, b))
    .slice(0, limit);

export const links = (store: NumberedStore): GraphLink[] =>
  read(store, (rows) => {
    if (!rows.analysed) return openByFile(store, rows);
    needAllLinked(store);
    return decidedById(store, rows, "1", []);
  });
export const unresolved = (store: NumberedStore): GraphLink[] =>
  read(store, (rows) => {
    if (!rows.analysed) return openByFile(store, rows);
    needAllLinked(store);
    return decidedById(store, rows, "l.state<2 AND l.state=0", []);
  });

/** A module's links, of all its files or of those at `paths`. */
const ofModule = (
  store: NumberedStore,
  module: string,
  paths: ReadonlySet<string> | undefined,
  parsedOnly: boolean,
  targets?: "hidden",
): GraphLink[] =>
  read(store, (rows) => {
    const files = statement(
      store,
      `SELECT id,path FROM file WHERE module=${wordOf}`,
    )
      .all(textColumn(module))
      .map((row) => ({ id: Number(row.id), path: textOf(row.path) }))
      .filter(({ path }) => !paths || paths.has(path));
    if (!rows.analysed)
      return openByFile(
        store,
        rows,
        undefined,
        files.map((f) => f.path),
      );
    const found: GraphLink[] = [];
    for (const { id, path } of files) {
      if (heldLinksOf(store, id)) {
        found.push(...openLinks(store, rows, path));
        continue;
      }
      const end = parsedOnly ? addedLinkKey(id, 0) : firstKey(id + 1);
      const range = [firstKey(id), end];
      for (const [, link] of decidedLinks(store, rows, inRange, range, targets))
        found.push(link);
    }
    return found.sort(byId);
  });
const inRange = "l.id>=? AND l.id<?";
export const moduleLinks = (store: NumberedStore, module: string) =>
  ofModule(store, module, undefined, true);
export const analysisLinks = (store: NumberedStore, module: string) =>
  ofModule(store, module, undefined, false);
export const analysisLinksAt = (
  store: NumberedStore,
  module: string,
  paths: ReadonlySet<string>,
) => ofModule(store, module, paths, false);
/** A resolver's input: parsed links presented open, with the decided data,
 * as the store in use gives them. */
export const moduleInputLinks = (store: NumberedStore, module: string) =>
  ofModule(store, module, undefined, true, "hidden");
export const moduleInputLinksAt = (
  store: NumberedStore,
  module: string,
  paths: ReadonlySet<string>,
) => ofModule(store, module, paths, true, "hidden");
export const toolchainLinkCounts = (store: NumberedStore, module: string) =>
  toolchainCounts(moduleLinks(store, module));
export const hasRustToolchainLinks = (store: NumberedStore): boolean =>
  read(
    store,
    (rows) =>
      rows.analysed &&
      !!statement(
        store,
        `SELECT 1 FROM file f CROSS JOIN decided_link l ON l.id>=f.id*${firstKey(1)} AND l.id<(f.id+1)*${firstKey(1)}
         WHERE f.module=${wordOf} AND instr(l.data,'"toolchain')>0 AND
           (json_type(l.data,'$.toolchain')='object' OR json_type(l.data,'$.toolchainLibrary')='object') LIMIT 1`,
      ).get("rust"),
  );

/** The links to a symbol: its own target, or a member of its set. */
function linksTo(key: number, kinds?: readonly string[]) {
  const values = kinds ? [key, JSON.stringify(kinds)] : [key];
  const kind = kinds ? ` AND kind IN ${wordsOf}` : "";
  return {
    keys: `SELECT id AS link,kind FROM link WHERE target=?${kind}
      UNION ALL SELECT c.link,l.kind FROM candidate c CROSS JOIN link l ON l.id=c.link WHERE c.symbol=?${kind}`,
    values: [...values, ...values] as SQLInputValue[],
  };
}
const oneOf = (kind: string | undefined) =>
  kind === undefined ? undefined : [kind];
/** The links to or from a symbol, by id or in source order. */
const ofSymbol = (
  store: NumberedStore,
  id: string,
  direction: "to" | "from",
  kinds: readonly string[] | undefined,
  select: (rows: Rows, where: string, values: SQLInputValue[]) => GraphLink[],
  open: (links: GraphLink[]) => GraphLink[] = (links) => links,
): GraphLink[] =>
  read(store, (rows) => {
    if (!rows.analysed)
      return direction === "from" ? open(openFrom(store, rows, id, kinds)) : [];
    needAllLinked(store);
    const key = symbolAt(store, rows, id);
    if (key === undefined) return [];
    if (direction === "from")
      return kinds
        ? select(rows, `l.source=? AND l.kind IN ${wordsOf}`, [
            key,
            JSON.stringify(kinds),
          ])
        : select(rows, "l.source=?", [key]);
    const { keys, values } = linksTo(key, kinds);
    return select(rows, `l.id IN (SELECT link FROM (${keys}))`, values);
  });
export const outgoing = (store: NumberedStore, id: string, kind?: string) =>
  ofSymbol(store, id, "from", oneOf(kind), (rows, where, values) =>
    decidedById(store, rows, where, values),
  );
export const incoming = (store: NumberedStore, id: string, kind?: string) =>
  ofSymbol(store, id, "to", oneOf(kind), (rows, where, values) =>
    decidedById(store, rows, where, values),
  );
export function incomingLinks(
  store: NumberedStore,
  id: string,
  kinds: readonly string[] | undefined,
  limit: number,
): GraphLink[] {
  queryLimit(limit);
  return ofSymbol(store, id, "to", kinds, (rows, where, values) =>
    inSourceOrder(store, rows, where, values, limit),
  );
}
export function callLinks(
  store: NumberedStore,
  id: string,
  direction: "incoming" | "outgoing" | "callees" | "first-per-target",
  limit: number,
): GraphLink[] {
  if (direction === "incoming")
    return incomingLinks(store, id, ["calls"], limit);
  queryLimit(limit);
  if (direction !== "first-per-target")
    return ofSymbol(
      store,
      id,
      "from",
      direction === "callees" ? ["calls", LOCAL_CALLS] : ["calls"],
      (rows, where, values) => inSourceOrder(store, rows, where, values, limit),
      (open) => placed(open, limit),
    );
  return read(store, (rows) => {
    const key = symbolAt(store, rows, id);
    return rows.analysed && key !== undefined
      ? inSourceOrder(
          store,
          rows,
          listed,
          [firstPerTarget(store, rows, key)],
          limit,
        )
      : [];
  });
}
/** The first call in `source` of each of its targets. A call with several
 * targets is kept if it is the first for any of them. */
function firstPerTarget(
  store: NumberedStore,
  rows: Rows,
  source: number,
): string {
  const first = new Map<
    unknown,
    { row: Record<string, unknown>; id: string }
  >();
  for (const row of statement(
    store,
    `SELECT l.id,l.public,l.start,coalesce(l.target,c.symbol) AS target
     FROM link l LEFT JOIN candidate c ON c.link=l.id AND l.target IS NULL
     WHERE l.source=? AND l.kind=${wordOf} AND (l.target IS NOT NULL OR c.symbol IS NOT NULL)
     ORDER BY l.start`,
  ).iterate(source, "calls")) {
    const known = first.get(row.target);
    if (known && known.row.start !== row.start) continue;
    const id = linkId(store, rows, row);
    if (!known || id < known.id) first.set(row.target, { row, id });
  }
  return keyList(new Set([...first.values()].map(({ row }) => Number(row.id))));
}
export const linksForFile = (
  store: NumberedStore,
  path: string,
  limit?: number,
): GraphLink[] =>
  read(store, (rows) => {
    if (limit !== undefined) queryLimit(limit);
    if (!rows.analysed) return placed(openLinks(store, rows, path), limit);
    needAllLinked(store);
    const file = fileNumber(store, path);
    return file === undefined
      ? []
      : inSourceOrder(store, rows, inRange, fileKeys(file), limit);
  });

/** Exact counts by kind of the links incomingLinks returns. */
export const incomingLinkCounts = (
  store: NumberedStore,
  id: string,
  kinds?: readonly string[],
): Record<string, number> =>
  read(store, (rows) => {
    const key = symbolAt(store, rows, id);
    if (!rows.analysed || key === undefined) return {};
    const { keys, values } = linksTo(key, kinds);
    return Object.fromEntries(
      statement(
        store,
        `SELECT w.text,count(*) AS links FROM (${keys}) JOIN word w ON w.id=kind GROUP BY w.text ORDER BY w.text`,
      )
        .all(...values)
        .map((row) => [textOf(row.text), Number(row.links)]),
    );
  });
export const incomingCallCount = (store: NumberedStore, id: string): number =>
  incomingLinkCounts(store, id, ["calls"]).calls ?? 0;

/** The uses of a library unit, or of one symbol in it. */
const usesOf = (symbol: string | undefined) =>
  `FROM library_use u JOIN library y ON y.id=u.library WHERE y.unit=?${symbol === undefined ? "" : " AND y.symbol=?"}`;
const usesValues = (unit: string, symbol: string | undefined) =>
  symbol === undefined
    ? [textColumn(unit)]
    : [textColumn(unit), textColumn(symbol)];
export const libraryUses = (
  store: NumberedStore,
  unit: string,
  symbol: string | undefined,
  limit: number,
): GraphLink[] =>
  read(store, (rows) => {
    queryLimit(limit);
    if (!rows.analysed) return [];
    // The first by id, which needs the id of every use.
    const stored = statement(store, "SELECT public FROM link WHERE id=?");
    const keys = rowArrays(
      store,
      `SELECT DISTINCT u.link ${usesOf(symbol)}`,
      usesValues(unit, symbol),
    )
      .map(([link]) => {
        const key = Number(link);
        const added = isAddedLink(key) ? stored.get(key)!.public : null;
        return { id: linkId(store, rows, { id: key, public: added }), key };
      })
      .sort(byId)
      .slice(0, limit)
      .map(({ key }) => key);
    return decidedById(store, rows, listed, [keyList(keys)]);
  });
export const libraryUseCount = (
  store: NumberedStore,
  unit: string,
  symbol: string | undefined,
): number =>
  read(store, (rows) =>
    rows.analysed
      ? Number(
          statement(
            store,
            `SELECT count(DISTINCT u.link) AS links ${usesOf(symbol)}`,
          ).get(...usesValues(unit, symbol))!.links,
        )
      : 0,
  );
export const hasLibraryUnit = (
  store: NumberedStore,
  unit: string,
  ecosystem: string,
): boolean =>
  read(
    store,
    (rows) =>
      rows.analysed &&
      !!statement(
        store,
        `SELECT 1 ${usesOf(undefined)} AND y.ecosystem=? LIMIT 1`,
      ).get(textColumn(unit), ecosystem),
  );

/** The library paths ending in `member` (`Iterator::next`). */
export const libraryMembers = (
  store: NumberedStore,
  member: string,
): Omit<GraphLibrary, "id">[] =>
  read(store, (rows) =>
    rows.analysed
      ? Array.from(
          statement(
            store,
            `SELECT DISTINCT ecosystem,unit,symbol,evidence FROM library
             WHERE symbol=? OR substr(symbol,-length(?))=? ORDER BY ecosystem,unit,symbol,evidence`,
          ).iterate(member, `::${member}`, `::${member}`),
          (row) => ({
            ecosystem: String(row.ecosystem),
            unit: textOf(row.unit),
            symbol: textOf(row.symbol),
            evidence: row.evidence as GraphLibrary["evidence"],
          }),
        )
      : [],
  );
/** Calls answered with a library trait's own method (`dispatch` on the
 * link), in source order. */
export const traitMethodUses = (
  store: NumberedStore,
  unit: string,
  symbol: string,
  limit: number,
): GraphLink[] =>
  read(store, (rows) => {
    queryLimit(limit);
    if (!rows.analysed) return [];
    return inSourceOrder(
      store,
      rows,
      `l.kind=${wordOf} AND l.id IN (SELECT u.link ${usesOf(symbol)})
       AND json_extract(l.data,'$.toolchainLibrary.dispatch') IS NOT NULL`,
      ["calls", ...usesValues(unit, symbol)],
      limit,
    );
  });

/** The symbols and links within `depth` links of a symbol. */
export const neighbourhood = (
  store: NumberedStore,
  id: string,
  depth: number,
  kind?: string,
): Neighbourhood =>
  read(store, (rows) => {
    if (!Number.isInteger(depth) || depth < 0 || depth > 100)
      throw Error("Depth must be an integer from 0 to 100");
    const symbol = getOne(store, rows, id);
    if (!symbol) return { symbols: [], links: [] };
    const visited = new Map([[id, symbol]]);
    const found = new Map<string, GraphLink>();
    let frontier = [id];
    for (let level = 0; level < depth && frontier.length; level++) {
      const next: string[] = [];
      for (const current of frontier)
        for (const link of [
          ...outgoing(store, current, kind),
          ...incoming(store, current, kind),
        ]) {
          if (found.has(link.id)) continue;
          found.set(link.id, link);
          for (const end of [
            link.sourceId,
            link.targetId,
            ...link.candidates.map((member) => member.id),
          ])
            if (end !== null && !visited.has(end)) {
              visited.set(end, getOne(store, rows, end)!);
              next.push(end);
            }
        }
      frontier = next;
    }
    return {
      symbols: [...visited.values()].sort(byId),
      links: [...found.values()].sort(byId),
    };
  });
const getOne = (store: NumberedStore, rows: Rows, id: string) =>
  selectSymbols(store, rows, "s.id=?", [symbolAt(store, rows, id) ?? null])[0];

/** The open links that may reach any of `targets`, by id, with which: found
 * by a target's name in the name as written, or by its id or its file and key
 * in the data. The caller judges the recorded evidence. */
export const unresolvedCallHints = (
  store: NumberedStore,
  targets: readonly GraphSymbol[],
  kinds: readonly string[] | undefined = ["calls"],
  wanted: (index: number) => boolean = () => true,
) =>
  readEach(store, function* (rows): Generator<{
    link: GraphLink;
    targets: number[];
  }> {
    if (!targets.length) return;
    const hints = rows.analysed
      ? storedHints(store, rows, targets, kinds)
      : parsedHints(store, rows, targets, kinds);
    for (const hint of hints.sort(byId)) {
      store.readCheckpoint?.();
      const indexes = hint.targets.filter(wanted);
      if (indexes.length) yield { link: hint.link(), targets: indexes };
    }
  });
/** A scan of every open link takes long enough to be in the way of another
 * read: where it may be called off, it asks so often. */
const SLICES = 32;
interface Hint {
  id: string;
  targets: number[];
  link: () => GraphLink;
}
function storedHints(
  store: NumberedStore,
  rows: Rows,
  targets: readonly GraphSymbol[],
  kinds: readonly string[] | undefined,
): Hint[] {
  const relevant = targets.map(
    (
      _,
      i,
    ) => `((instr(l.name,?)>0 OR instr(l.data,?)>0 OR (instr(l.data,?)>0 AND EXISTS(
        SELECT 1 FROM json_each(l.data,'$.targets') hint
        WHERE CASE WHEN hint.type='object' THEN json_extract(hint.value,'$.file') END=?
          AND CASE WHEN hint.type='object' THEN json_extract(hint.value,'$.key') END=?)))
      AND f.module=${wordOf}) AS t${i}`,
  );
  const open = statement(
    store,
    `SELECT * FROM (SELECT l.id,l.public,${relevant.join(",")} FROM decided_link l CROSS JOIN file f ON f.id=${fileOfKey("l.id")}
       WHERE l.state<2 AND l.state=0 AND l.id>=? AND l.id<?${kinds ? ` AND l.kind IN ${wordsOf}` : ""})
     WHERE ${targets.map((_, i) => `t${i}`).join(" OR ")}`,
  );
  const { files } = statement(
    store,
    "SELECT coalesce(max(id),0)+1 AS files FROM file",
  ).get() as { files: number };
  const slices = store.readCheckpoint ? Math.min(SLICES, files) : 1;
  const found: Hint[] = [];
  for (let slice = 0; slice < slices; slice++) {
    store.readCheckpoint?.();
    const rowsHere = open.iterate(
      ...targets.flatMap((t) => [
        t.name,
        t.id,
        JSON.stringify(t.key),
        t.file,
        t.key,
        textColumn(t.module),
      ]),
      firstKey(Math.floor((files * slice) / slices)),
      firstKey(Math.floor((files * (slice + 1)) / slices)),
      ...(kinds ? [JSON.stringify(kinds)] : []),
    );
    for (const row of rowsHere)
      found.push({
        id: linkId(store, rows, row),
        targets: targets.flatMap((_, i) => (row[`t${i}`] ? [i] : [])),
        link: () => decidedById(store, rows, "l.id=?", [Number(row.id)])[0]!,
      });
  }
  return found;
}
/** The same from the parsed files, each read only if it holds such a text. */
function parsedHints(
  store: NumberedStore,
  rows: Rows,
  targets: readonly GraphSymbol[],
  kinds: readonly string[] | undefined,
): Hint[] {
  const holds = targets.map(() => "instr(p.links,?)>0 OR instr(p.links,?)>0");
  const paths = statement(
    store,
    `SELECT f.path FROM parsed_file p JOIN file f ON f.id=p.id WHERE ${holds.join(" OR ")}`,
  )
    .all(
      ...targets.flatMap((t) => [
        JSON.stringify(t.name).slice(1, -1),
        JSON.stringify(t.key),
      ]),
    )
    .map((row) => textOf(row.path));
  return openByFile(
    store,
    rows,
    (link) => !kinds || kinds.includes(link.kind),
    paths,
  ).flatMap((link) => {
    const data = JSON.stringify(link.data ?? null);
    const found = targets.flatMap((t, i) =>
      link.module === t.module &&
      (link.targetName.includes(t.name) || data.includes(JSON.stringify(t.key)))
        ? [i]
        : [],
    );
    return found.length
      ? { id: link.id, targets: found, link: () => link }
      : [];
  });
}

/** Totals over the graph, from one statement. */
export const countsWithFirstProblem = (store: NumberedStore) =>
  read(store, (rows) => {
    const open = rows.analysed
      ? "(SELECT count(*) FROM link WHERE state<2 AND state=0)"
      : "(SELECT coalesce(sum(json_array_length(links)),0) FROM parsed_file)";
    const row = statement(
      store,
      `SELECT (SELECT count(*) FROM ${rows.analysed ? "file" : "parsed_file"}) AS files,(SELECT count(*) FROM ${rows.symbol}) AS symbols,
         ${rows.analysed ? "(SELECT count(*) FROM link)" : open} AS links,${open} AS unresolved,
         ${rows.analysed ? "(SELECT count(*) FROM link WHERE state<2 AND state=1)" : "0"} AS library,
         count(*) FILTER (WHERE status='failed') AS failed,count(*) FILTER (WHERE status='partial') AS partial,
         min(f.path) AS firstProblem
       FROM ${rows.result} r CROSS JOIN file f ON f.id=r.id WHERE ${problemStatus}`,
    ).get()!;
    return {
      counts: {
        files: Number(row.files),
        symbols: Number(row.symbols),
        links: Number(row.links),
        failed: Number(row.failed),
        partial: Number(row.partial),
        unresolved: Number(row.unresolved),
        library: Number(row.library),
      },
      ...(row.firstProblem !== null && {
        firstProblem: textOf(row.firstProblem),
      }),
    };
  });
export const counts = (store: NumberedStore) =>
  countsWithFirstProblem(store).counts;
