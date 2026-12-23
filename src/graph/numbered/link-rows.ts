// SPDX-License-Identifier: MIT
// A graph's links from their rows. A link's data has two versions: as its
// file was analysed (`analysedLinks`, part of the file's own result) and as
// decided, with its targets (`decidedLinks`, what questions are answered with).
import type { SQLInputValue } from "node:sqlite";
import { compare, undecidedLinks } from "../identity.js";
import type {
  GraphLibrary,
  GraphLink,
  Json,
  LibraryEvidence,
  LinkDraft,
  SymbolDraft,
} from "../types.js";
import { heldLinksOf } from "./held-links.js";
import { addedLinkKey, fileOfKey, firstKey } from "./keys.js";
import {
  dataOf,
  fileKeys,
  fileOf,
  lookUp,
  rowArrays,
  symbolFields,
  symbolId,
  wordAt,
  wordsOf,
  type Rows,
  type SymbolFacts,
} from "./read.js";
import { jsonColumn } from "./rows.js";
import { linkStates } from "./schema.js";
import { fileNumber, statement, type NumberedStore } from "./store.js";
import { textOf } from "./text.js";

/**
 * One of a file's symbols or links as its analysis gave it, its data still
 * the stored JSON text.
 */
export interface Draft<Fields> {
  fields: Fields;
  data: string | null;
}
/** The drafts as objects. Their data is parsed as one text: that costs less
 * than a parse for each. */
export function draftObjects<T>(
  drafts: readonly Draft<T>[],
): (T & { data?: Json })[] {
  const texts = drafts.map(({ data }) => data ?? "null");
  const values = JSON.parse(`[${texts.join(",")}]`) as Json[];
  return drafts.map(({ fields, data }, i) => {
    const own: { data?: Json } = data === null ? {} : { data: values[i]! };
    return { ...fields, ...own };
  });
}

/** A file's symbols as analysed, by number and in the analysis's order. */
export const analysedSymbols = (
  store: NumberedStore,
  rows: Rows,
  file: number,
): Map<number, Draft<Omit<SymbolDraft, "data">>> =>
  new Map(
    statement(
      store,
      `SELECT id,key,name,identity,kind,start,stop,data FROM ${rows.symbol} WHERE id>=? AND id<? ORDER BY place`,
    )
      .all(...fileKeys(file))
      .map((row) => [
        Number(row.id),
        {
          fields: symbolFields(store, row),
          data: row.data as string | null,
        },
      ]),
  );
/**
 * A file's links as its analysis gave them, in its order; of `kinds` only,
 * where given. What a decision changed in one is not here (`decidedLinks`).
 * `keyOf` gives the key of the file's symbols by number.
 */
export function analysedLinks(
  store: NumberedStore,
  rows: Rows,
  file: number,
  keyOf: (symbol: number) => string,
  kinds?: readonly string[],
): Draft<Omit<LinkDraft, "data">>[] {
  const undecided = undecidedDrafts(store, rows, file);
  if (undecided)
    return ofKinds(undecided, kinds).map(({ data, ...fields }) => ({
      fields,
      data: jsonColumn(data),
    }));
  return rowArrays(
    store,
    `SELECT source,name,kind,start,stop,data FROM link WHERE id>=? AND id<?
     ${kinds ? `AND kind IN ${wordsOf}` : ""} ORDER BY id`,
    [
      firstKey(file),
      addedLinkKey(file, 0),
      ...(kinds ? [JSON.stringify(kinds)] : []),
    ],
  ).map(([source, name, kind, start, stop, data]) => ({
    fields: {
      sourceKey: source === null ? null : keyOf(Number(source)),
      kind: wordAt(store, kind),
      targetName: textOf(name),
      range: { start: Number(start), end: Number(stop) },
    },
    data: data as string | null,
  }));
}

const ofKinds = (links: readonly LinkDraft[], kinds?: readonly string[]) =>
  links.filter((link) => !kinds || kinds.includes(link.kind));
/** `analysedLinks` as objects: those outside `link` need no text for it. */
export function analysedLinkDrafts(
  store: NumberedStore,
  rows: Rows,
  file: number,
  keyOf: (symbol: number) => string,
  kinds?: readonly string[],
): LinkDraft[] {
  const undecided = undecidedDrafts(store, rows, file);
  return undecided
    ? ofKinds(undecided, kinds)
    : draftObjects(analysedLinks(store, rows, file, keyOf, kinds));
}

/** A file's links while a first index has them outside `link`: as parsed for
 * its readers, as analysed for the run itself until they are decided. */
export function undecidedDrafts(
  store: NumberedStore,
  rows: Rows,
  file: number,
): readonly LinkDraft[] | undefined {
  if (rows.analysed) return heldLinksOf(store, file);
  const row = statement(store, "SELECT links FROM parsed_file WHERE id=?").get(
    file,
  )!;
  return JSON.parse(row.links as string) as LinkDraft[];
}

/** The links of a file that has them outside `link`: none is decided. */
export function openLinks(
  store: NumberedStore,
  rows: Rows,
  path: string,
): GraphLink[] {
  const file = fileNumber(store, path);
  if (file === undefined) return [];
  const ids = new Map(
    statement(
      store,
      `SELECT s.key,${symbolId("s")} AS id FROM ${rows.symbol} s WHERE s.id>=? AND s.id<?`,
    )
      .all(...fileKeys(file))
      .map((row) => [textOf(row.key), row.id as string]),
  );
  return undecidedLinks(
    store.projectId,
    fileOf(store, rows, firstKey(file)),
    undecidedDrafts(store, rows, file) ?? [],
    ids,
  );
}

/** A link's public id: stored for an added one, made from its place for a
 * parsed one. */
export function linkId(
  store: NumberedStore,
  rows: Rows,
  row: Record<string, unknown>,
): string {
  if (row.public !== null)
    return `link:${Buffer.from(row.public as Uint8Array).toString("hex")}`;
  const key = Number(row.id);
  return fileOf(store, rows, key).linkId(key % firstKey(1));
}

/**
 * The links as decided that `where` selects, by key. Their fields are in the
 * order a decision gives an added link: an index compares the two. With
 * `targets` hidden each is presented open, as a resolver takes it: its data stays the decided.
 */
export function* decidedLinks(
  store: NumberedStore,
  rows: Rows,
  where: string,
  values: SQLInputValue[],
  targets: "shown" | "hidden" = "shown",
): Generator<[number, GraphLink]> {
  // One target, or else the members of a set and the library targets.
  const among = (column: string, table: string) =>
    `CASE WHEN l.target IS NULL AND l.state>0 THEN (SELECT group_concat(${column}) FROM ${table} WHERE link=l.id) END`;
  const reach =
    targets === "shown"
      ? `l.state,l.target,${among("symbol", "candidate")} AS members,${among("library", "library_use")} AS libraries`
      : "0 AS state,NULL AS target,NULL AS members,NULL AS libraries";
  for (const [
    id,
    added,
    from,
    kind,
    start,
    stop,
    name,
    data,
    state,
    to,
    members,
    libraries,
  ] of rowArrays(
    store,
    `SELECT l.id,l.public,l.source,l.kind,l.start,l.stop,l.name,l.data,${reach} FROM decided_link l WHERE ${where}`,
    values,
  )) {
    const key = Number(id);
    const { path, module, status } = fileOf(store, rows, key);
    const source = from === null ? null : symbolOf(store, rows, Number(from));
    const target = to === null ? null : symbolOf(store, rows, Number(to));
    const link: GraphLink = {
      sourceKey: source && source.key,
      kind: wordAt(store, kind),
      targetName: textOf(name),
      range: { start: Number(start), end: Number(stop) },
      ...dataOf(data),
      id: linkId(store, rows, { id, public: added }),
      file: path,
      module,
      origin: added === null ? "parse" : "analysis",
      sourceId: source && source.id,
      targetId: target && target.id,
      targetStatus: target && target.status,
      sourceStatus: status,
      candidates: numbers(members)
        .map((member) => {
          const { id, status } = symbolOf(store, rows, member);
          return { id, status };
        })
        .sort(byId),
      resolution: linkStates[Number(state)]!,
    };
    if (libraries !== null)
      link.libraries = numbers(libraries)
        .map((library) => libraryOf(store, rows, library))
        .sort(byId);
    yield [key, link];
  }
}
const numbers = (list: unknown): number[] =>
  list === null ? [] : (list as string).split(",").map(Number);
/** The order most answers have. */
export const byId = (a: { id: string }, b: { id: string }): number =>
  compare(a.id, b.id);
/** `decidedLinks`, ordered by public id. */
export const decidedById = (
  ...selection: Parameters<typeof decidedLinks>
): GraphLink[] =>
  Array.from(decidedLinks(...selection), ([, link]) => link).sort(byId);

const symbolOf = (store: NumberedStore, rows: Rows, key: number): SymbolFacts =>
  lookUp(rows.symbols, key, () => {
    const row = statement(
      store,
      `SELECT ${symbolId("s")} AS id,s.key FROM symbol s WHERE s.id=?`,
    ).get(key)!;
    const { status } = fileOf(store, rows, key);
    return { id: row.id as string, key: textOf(row.key), status };
  });
const libraryOf = (
  store: NumberedStore,
  rows: Rows,
  number: number,
): GraphLibrary =>
  lookUp(rows.libraries, number, () => {
    const row = statement(
      store,
      "SELECT *,lower(hex(public)) AS hex FROM library WHERE id=?",
    ).get(number)!;
    return {
      id: `library:${row.hex as string}`,
      ecosystem: row.ecosystem as string,
      unit: textOf(row.unit),
      ...(row.symbol === null ? {} : { symbol: textOf(row.symbol) }),
      ...(row.version === null
        ? {}
        : {
            version: textOf(row.version),
            versionSource: textOf(row.version_source),
          }),
      evidence: row.evidence as LibraryEvidence,
    };
  });

/**
 * The first `limit` links `where` selects, in source order: by file, then
 * where each is written, then by id. Only links that can be among them are
 * read in full.
 */
export function inSourceOrder(
  store: NumberedStore,
  rows: Rows,
  where: string,
  values: SQLInputValue[],
  limit = Infinity,
): GraphLink[] {
  /** The rank of each link's place; links at one place share it. */
  const places = new Map<number, number>();
  let rank = 0;
  let last: Record<string, unknown> = {};
  for (const row of statement(
    store,
    `SELECT l.id AS key,f.path,l.start FROM link l CROSS JOIN file f ON f.id=${fileOfKey("l.id")}
     WHERE ${where} ORDER BY f.path,l.start`,
  ).iterate(...values)) {
    if (row.path !== last.path || row.start !== last.start) {
      if (places.size >= limit) break;
      rank++;
    }
    places.set(Number(row.key), rank);
    last = row;
  }
  return Array.from(decidedLinks(store, rows, listed, [keyList(places.keys())]))
    .sort(([a, x], [b, y]) => places.get(a)! - places.get(b)! || byId(x, y))
    .slice(0, limit)
    .map(([, link]) => link);
}
/** Selects links by a JSON array of their keys. */
export const listed = "l.id IN (SELECT value FROM json_each(?))";
export const keyList = (keys: Iterable<number>): string =>
  JSON.stringify([...keys]);
