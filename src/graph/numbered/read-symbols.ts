// SPDX-License-Identifier: MIT
// Reads of a graph's symbols: by id, name, text, file and position.
import { queryLimit } from "../store-symbols.js";
import type { GraphSymbol, SymbolQuery, SymbolReference } from "../types.js";
import { idBytes } from "./keys.js";
import {
  fileKeys,
  fileOf,
  isSymbolId,
  wordAt,
  besideSymbols,
  read,
  readEach,
  selectSymbols,
  symbolsNamed,
  idList,
  symbolId,
  wordOf,
  ANONYMOUS,
} from "./read.js";
import { byPublicId } from "./schema.js";
import { fileNumber, statement, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

const identity = "coalesce(s.identity,s.name)";
const scoped = "coalesce(json_extract(s.data,'$.scoped'),0)";

export const findSymbols = (
  store: NumberedStore,
  query: SymbolQuery = {},
): GraphSymbol[] =>
  read(store, (rows) => {
    const where = ["1"];
    const values: (string | number | Uint8Array)[] = [];
    if (query.name !== undefined) {
      where.push("s.name=?");
      values.push(textColumn(query.name));
    }
    if (query.kind !== undefined) {
      where.push(`s.kind=${wordOf}`);
      values.push(textColumn(query.kind));
    }
    if (query.file !== undefined) {
      const file = fileNumber(store, query.file);
      if (file === undefined) return [];
      where.push("s.id>=? AND s.id<?");
      values.push(...fileKeys(file));
    }
    return selectSymbols(store, rows, where.join(" AND "), values);
  });

export const symbolsOfFiles = (
  store: NumberedStore,
  paths: readonly string[],
): Map<string, GraphSymbol[]> =>
  read(
    store,
    () =>
      new Map(
        [...new Set(paths)].map((file) => [file, findSymbols(store, { file })]),
      ),
  );

export const getSymbol = (
  store: NumberedStore,
  id: string,
): GraphSymbol | undefined =>
  read(store, (rows) =>
    isSymbolId(id)
      ? selectSymbols(store, rows, byPublicId, [idBytes(id)])[0]
      : undefined,
  );

export const symbolReferences = (
  store: NumberedStore,
  ids: ReadonlySet<string>,
): SymbolReference[] =>
  read(store, (rows) =>
    statement(
      store,
      `SELECT named.value AS id,s.id AS symbol,s.key FROM ${symbolsNamed(rows)}`,
    )
      .all(idList(ids))
      .map((row) => {
        const { path, status } = fileOf(store, rows, Number(row.symbol));
        return {
          id: row.id as string,
          file: path,
          key: textOf(row.key),
          status,
        };
      }),
  );

export const searchSymbols = (
  store: NumberedStore,
  text: string,
  limit: number,
  caseSensitive = false,
): GraphSymbol[] =>
  read(store, (rows) => {
    queryLimit(limit);
    const folded = (value: string) =>
      caseSensitive ? value : `lower(${value})`;
    const [name, needle] = [folded("s.name"), folded("?1")];
    const own = folded(identity);
    // Each scan is of an index that holds the name, so no row is read to
    // decide a match.
    return selectSymbols(
      store,
      rows,
      `s.id IN (SELECT id FROM ${rows.symbol} WHERE instr(${folded("name")},${needle})>0
         UNION ALL SELECT id FROM ${rows.symbol} WHERE identity IS NOT NULL AND instr(${folded("identity")},${needle})>0)`,
      [text, limit],
      `${ANONYMOUS},CASE WHEN ${name}=${needle} OR ${own}=${needle} THEN 0
         WHEN instr(${name},${needle})=1 OR instr(${own},${needle})=1 THEN 1 ELSE 2 END,
       ${scoped},${name},s.name,f.path,k.text,s.public LIMIT ?2`,
      besideSymbols,
    );
  });

/** Each declaration's words, one row at a time, file by file. Generated and
 * block-local symbols are left out. */
export const symbolWordRows = (store: NumberedStore) =>
  readEach(store, function* (rows) {
    // Not a kept statement: another walk may begin before this one ends.
    for (const row of store.db
      .prepare(
        `SELECT ${symbolId("s")} AS id,s.id AS symbol,s.name,${identity} AS identity,s.kind,s.start,s.stop,
         json_extract(s.data,'$.doc') AS doc
       FROM ${rows.symbol} s JOIN file f ON f.id=${fileOfKey("s.id")}
       WHERE NOT ${ANONYMOUS} AND NOT ${scoped}
       ORDER BY f.path,s.start,s.public`,
      )
      .iterate())
      yield {
        id: row.id as string,
        name: textOf(row.name),
        identity: textOf(row.identity),
        kind: wordAt(store, row.kind),
        file: fileOf(store, rows, Number(row.symbol)).path,
        start: Number(row.start),
        end: Number(row.stop),
        doc: typeof row.doc === "string" ? row.doc : "",
      };
  });

/** The symbols of one file that `where` selects. */
const inFile = (
  store: NumberedStore,
  path: string,
  where: string,
  values: number[],
  order?: string,
): GraphSymbol[] =>
  read(store, (rows) => {
    const file = fileNumber(store, path);
    return file === undefined
      ? []
      : selectSymbols(
          store,
          rows,
          `s.id>=? AND s.id<? AND ${where}`,
          [...fileKeys(file), ...values],
          order,
        );
  });

export const symbolsAt = (
  store: NumberedStore,
  file: string,
  start: number,
  end: number,
  point: boolean,
): GraphSymbol[] =>
  point
    ? inFile(
        store,
        file,
        "(s.start<=? AND s.stop>? OR s.start=s.stop AND s.start=?)",
        [start, start, start],
      )
    : inFile(
        store,
        file,
        "(s.start<? AND s.stop>? OR s.start=s.stop AND s.start>=? AND s.start<?)",
        [end, start, start, end],
      );

export function symbolsForFile(
  store: NumberedStore,
  path: string,
  limit: number,
): GraphSymbol[] {
  queryLimit(limit);
  const member = "json_extract(s.data,'$.typeMember')";
  // Generated symbols after named ones; a type literal's members after other
  // scoped symbols, by position.
  return inFile(
    store,
    path,
    "1",
    [limit],
    `${ANONYMOUS},${scoped},coalesce(${member},0),CASE WHEN ${member} THEN s.start END,s.public LIMIT ?`,
  );
}

/** Whether a call leads to the symbol `s`. */
const called = `(EXISTS(SELECT 1 FROM link l WHERE l.target=s.id AND l.kind=(SELECT id FROM word WHERE text='calls'))
  OR EXISTS(SELECT 1 FROM candidate c JOIN link l ON l.id=c.link WHERE c.symbol=s.id AND l.kind=(SELECT id FROM word WHERE text='calls')))`;

/** Symbols whose name or identity is `name`: those whose identity it is
 * before members that only share the name, block-local ones last. A member
 * that no declaration names is left out beside a declared one, unless
 * something calls it: a name that has one declaration gives one answer. */
export const namedSymbols = (
  store: NumberedStore,
  name: string,
  limit: number,
  /** Only in this file or the files under this folder ("" is every file). */
  under = "",
): GraphSymbol[] =>
  read(store, (rows) => {
    queryLimit(limit);
    const asked = `(s.name=?1 OR s.identity=?1) AND (?2='' OR f.path=?2 OR substr(f.path,1,length(?2)+1)=?2||'/')`;
    const kept = rows.analysed
      ? `(NOT ${ANONYMOUS} OR ${called})`
      : `NOT ${ANONYMOUS}`;
    return selectSymbols(
      store,
      rows,
      `${asked} AND (${kept} OR NOT EXISTS(SELECT 1 FROM ${rows.symbol} s ${besideSymbols} WHERE ${asked} AND NOT ${ANONYMOUS}))`,
      [textColumn(name), under, limit],
      `${ANONYMOUS},${scoped},${identity}<>?1,f.path,s.public LIMIT ?3`,
      besideSymbols,
    );
  });

/** Symbols named `name` whose identity contains `fragment`. */
export const namedSymbolsWith = (
  store: NumberedStore,
  name: string,
  fragment: string,
  limit: number,
): GraphSymbol[] =>
  read(store, (rows) => {
    queryLimit(limit);
    return selectSymbols(
      store,
      rows,
      `s.name=? AND instr(${identity},?)>0`,
      [textColumn(name), fragment, limit],
      `${scoped},f.path,s.public LIMIT ?`,
      besideSymbols,
    );
  });
