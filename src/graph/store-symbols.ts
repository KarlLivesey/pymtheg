// SPDX-License-Identifier: MIT
import type { DatabaseSync } from "node:sqlite";
import type { GraphSymbol, SymbolQuery, SymbolReference } from "./types.js";
import { prepared } from "./store-schema.js";

/** A query's row limit: an integer from 1 to 10001. */
export function queryLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10001)
    throw Error("Invalid graph query limit");
}

export function findSymbols(
  db: DatabaseSync,
  query: SymbolQuery = {},
): GraphSymbol[] {
  const conditions: string[] = [];
  const values: string[] = [];
  for (const key of ["name", "kind", "file"] as const)
    if (query[key] !== undefined) {
      conditions.push(`${key}=?`);
      values.push(query[key]);
    }
  return Array.from(
    prepared(
      db,
      `SELECT body FROM graph_symbols ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""} ORDER BY id`,
    ).iterate(...values),
    (row) => JSON.parse(row.body as string) as GraphSymbol,
  );
}
export function symbolReferences(
  db: DatabaseSync,
  ids: ReadonlySet<string>,
): SymbolReference[] {
  if (!ids.size) return [];
  return db
    .prepare(
      `SELECT id,file,json_extract(body,'$.key') AS key,
      json_extract(body,'$.status') AS status FROM graph_symbols
      WHERE id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify([...ids]))
    .map((row) => ({
      id: row.id as string,
      file: row.file as string,
      key: row.key as string,
      status: row.status as SymbolReference["status"],
    }));
}
export function getSymbol(
  db: DatabaseSync,
  id: string,
): GraphSymbol | undefined {
  const row = prepared(db, "SELECT body FROM graph_symbols WHERE id=?").get(id);
  return row ? (JSON.parse(row.body as string) as GraphSymbol) : undefined;
}
export function searchSymbols(
  db: DatabaseSync,
  text: string,
  limit: number,
  caseSensitive = false,
): GraphSymbol[] {
  queryLimit(limit);
  const name = caseSensitive ? "name" : "lower(name)";
  const identity = caseSensitive
    ? "json_extract(body,'$.identity')"
    : "lower(json_extract(body,'$.identity'))";
  const needle = caseSensitive ? "?" : "lower(?)";
  const order = `ORDER BY CASE WHEN json_extract(body,'$.data.anonymous') THEN 1 ELSE 0 END,
        CASE WHEN ${name}=${needle} OR ${identity}=${needle} THEN 0
        WHEN instr(${name},${needle})=1 OR instr(${identity},${needle})=1 THEN 1 ELSE 2 END,
        COALESCE(json_extract(body,'$.data.scoped'),0),
        ${name},name,file,kind,id LIMIT ?`;
  // The matching ids come from scans of the name and identity indexes,
  // which hold both values: no symbol's JSON is read to decide a match,
  // only to order and return the matches. The same rows as the scan of the
  // table below, so the same order and pages; that scan answers a store
  // without the indexes.
  const run = (sql: string) =>
    db
      .prepare(sql)
      .all(text, text, text, text, text, text, limit)
      .map((row) => JSON.parse(row.body as string) as GraphSymbol);
  try {
    return run(`SELECT body FROM graph_symbols WHERE id IN (
        SELECT id FROM graph_symbols INDEXED BY graph_symbol_name
          WHERE instr(${name},${needle})>0
        UNION SELECT id FROM graph_symbols INDEXED BY graph_symbol_identity
          WHERE instr(${identity},${needle})>0)
      ${order}`);
  } catch (error) {
    if (!/no such index/.test(String(error))) throw error;
    return run(`SELECT body FROM graph_symbols
      WHERE instr(${name},${needle})>0 OR instr(${identity},${needle})>0
      ${order}`);
  }
}
/** What a declaration is called, where it stands, and its documentation
 * comment. */
export interface SymbolWords {
  id: string;
  name: string;
  identity: string;
  kind: string;
  file: string;
  start: number;
  end: number;
  doc: string;
}
/** Each declaration's words, one row at a time, file by file. Generated and
 * block-local symbols are left out. */
export function* symbolWordRows(db: DatabaseSync): Generator<SymbolWords> {
  for (const row of db
    .prepare(
      `SELECT id,name,kind,file,json_extract(body,'$.identity') AS identity,
        json_extract(body,'$.range.start') AS start,
        json_extract(body,'$.range.end') AS end,
        json_extract(body,'$.data.doc') AS doc
      FROM graph_symbols
      WHERE NOT COALESCE(json_extract(body,'$.data.anonymous'),0)
        AND NOT COALESCE(json_extract(body,'$.data.scoped'),0)
      ORDER BY file,start,id`,
    )
    .iterate())
    yield {
      id: row.id as string,
      name: row.name as string,
      identity: row.identity as string,
      kind: row.kind as string,
      file: row.file as string,
      start: Number(row.start ?? 0),
      end: Number(row.end ?? 0),
      doc: typeof row.doc === "string" ? row.doc : "",
    };
}
export function symbolsAt(
  db: DatabaseSync,
  file: string,
  start: number,
  end: number,
  point: boolean,
): GraphSymbol[] {
  const first = "json_extract(body,'$.range.start')",
    last = "json_extract(body,'$.range.end')";
  return db
    .prepare(
      `SELECT body FROM graph_symbols WHERE file=? AND
      ${point ? `(${first}<=? AND ${last}>? OR ${first}=${last} AND ${first}=?)` : `(${first}<? AND ${last}>? OR ${first}=${last} AND ${first}>=? AND ${first}<?)`}
      ORDER BY id`,
    )
    .all(file, ...(point ? [start, start, start] : [end, start, start, end]))
    .map((row) => JSON.parse(row.body as string) as GraphSymbol);
}
/** Symbols named `name` or whose identity is `name`: declarations whose
 * identity is exactly `name` (a top-level declaration of that name, or the
 * qualified identity asked for) before members and fields that only share
 * the name, block-local symbols last; then by file. */
export function namedSymbols(
  db: DatabaseSync,
  name: string,
  limit: number,
  /** Only in this file or the files under this folder ("" is every file),
   * so matches elsewhere never use up the limit. */
  under = "",
): GraphSymbol[] {
  queryLimit(limit);
  return db
    .prepare(
      `SELECT body FROM graph_symbols WHERE (name=? OR json_extract(body,'$.identity')=?)
         AND (?='' OR file=? OR substr(file,1,length(?)+1)=?||'/')
         ORDER BY COALESCE(json_extract(body,'$.data.scoped'),0),json_extract(body,'$.identity')<>?,file,id LIMIT ?`,
    )
    .all(name, name, under, under, under, under, name, limit)
    .map((row) => JSON.parse(row.body as string) as GraphSymbol);
}
/** Symbols named `name` whose identity contains `fragment`. */
export function namedSymbolsWith(
  db: DatabaseSync,
  name: string,
  fragment: string,
  limit: number,
): GraphSymbol[] {
  queryLimit(limit);
  return db
    .prepare(
      `SELECT body FROM graph_symbols
         WHERE name=? AND instr(json_extract(body,'$.identity'),?)>0
         ORDER BY COALESCE(json_extract(body,'$.data.scoped'),0),file,id LIMIT ?`,
    )
    .all(name, fragment, limit)
    .map((row) => JSON.parse(row.body as string) as GraphSymbol);
}
export function symbolsForFile(
  db: DatabaseSync,
  path: string,
  limit: number,
): GraphSymbol[] {
  queryLimit(limit);
  return db
    .prepare(
      // Generated symbols (a language's `data.anonymous`) after named ones;
      // a type literal's members (`data.typeMember`) after other scoped
      // symbols, by position.
      `SELECT body FROM graph_symbols WHERE file=?
         ORDER BY CASE WHEN json_extract(body,'$.data.anonymous') THEN 1 ELSE 0 END,
           COALESCE(json_extract(body,'$.data.scoped'),0),
           COALESCE(json_extract(body,'$.data.typeMember'),0),
           CASE WHEN json_extract(body,'$.data.typeMember')
             THEN json_extract(body,'$.range.start') END,
           id LIMIT ?`,
    )
    .all(path, limit)
    .map((row) => JSON.parse(row.body as string) as GraphSymbol);
}
