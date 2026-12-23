// SPDX-License-Identifier: MIT
// The rows of one file's symbols and links, and of its result without them.
import type { SQLInputValue } from "node:sqlite";
import { fileSymbols } from "../identity.js";
import type { GraphFile, GraphSymbol, Json } from "../types.js";
import { idBytes, newFileNumber, symbolKey } from "./keys.js";
import { statement, wordNumber, type NumberedStore } from "./store.js";
import { textColumn } from "./text.js";

/** A JSON column: null where the fact is absent. */
export const jsonColumn = (value: Json | undefined): string | null =>
  value === undefined ? null : JSON.stringify(value);

/** A file's result without its symbols and links, for the result tables:
 * `counts` go between what is short and what can be long. */
export const resultRow = (
  id: number,
  { result }: GraphFile,
  ...counts: number[]
): SQLInputValue[] => [
  id,
  result.status,
  result.failureKind ?? null,
  ...counts,
  JSON.stringify(result.diagnostics),
  jsonColumn(result.data),
];

/** Rows written by one statement run: binding many at once costs less. */
const TOGETHER = 24;
/** Inserts rows of `width` values each. */
export function insertRows(
  store: NumberedStore,
  table: string,
  width: number,
  rows: readonly SQLInputValue[][],
): void {
  const row = `(${Array(width).fill("?").join(",")})`;
  const insert = `INSERT INTO ${table} VALUES `;
  let next = 0;
  if (rows.length >= TOGETHER) {
    const many = statement(store, insert + Array(TOGETHER).fill(row).join(","));
    for (; next + TOGETHER <= rows.length; next += TOGETHER)
      many.run(...rows.slice(next, next + TOGETHER).flat());
  }
  const one = statement(store, insert + row);
  for (; next < rows.length; next++) one.run(...rows[next]!);
}

/** The columns of a symbol's row after its key, and their values for each of
 * a file's symbols with the key links name it by in the file's result. */
export const symbolColumns = [
  "public",
  "name",
  "identity",
  "kind",
  "start",
  "stop",
  "ordinal",
  "key",
  "data",
  "place",
];
export const symbolRows = (
  store: NumberedStore,
  file: GraphFile,
  symbols: readonly GraphSymbol[] = fileSymbols(store.projectId, file),
): { key: string; values: SQLInputValue[] }[] =>
  symbols.map((symbol, place) => ({
    key: symbol.key,
    values: [
      idBytes(symbol.id),
      textColumn(symbol.name),
      symbol.identity === symbol.name ? null : textColumn(symbol.identity),
      wordNumber(store, symbol.kind),
      symbol.range.start,
      symbol.range.end,
      symbol.ordinal,
      textColumn(symbol.key),
      jsonColumn(symbol.data),
      place,
    ],
  }));
/** Writes a file's symbols and returns their rows' keys by symbol key. */
export function insertSymbols(
  store: NumberedStore,
  table: "symbol" | "parsed_symbol",
  id: number,
  file: GraphFile,
  symbols?: readonly GraphSymbol[],
): Map<string, number> {
  const keys = new Map<string, number>();
  const rows = symbolRows(store, file, symbols).map(
    ({ key, values }, position) => {
      const number = symbolKey(id, position);
      keys.set(key, number);
      return [number, ...values];
    },
  );
  insertRows(store, table, 11, rows);
  return keys;
}

/** Gives the keys from `first` that `taken` leaves free, one by one. */
export function freeKeys(first: number, taken: Iterable<number>): () => number {
  const used = new Set(taken);
  let next = first;
  return () => {
    while (used.has(next)) next++;
    return next++;
  };
}

/** Whether a column holds this value. Bytes are compared as bytes. */
export const holds = (stored: unknown, value: SQLInputValue): boolean =>
  stored === value ||
  (stored instanceof Uint8Array &&
    value instanceof Uint8Array &&
    Buffer.compare(stored, value) === 0);
/**
 * Makes a stored row hold these values and says whether any differed. Only
 * the columns that differ are written: SQLite renews the entries of every
 * index on a column it is given, also with the value it had.
 */
export function updateRow(
  store: NumberedStore,
  table: string,
  columns: readonly string[],
  stored: Record<string, unknown>,
  values: readonly SQLInputValue[],
): boolean {
  const changed = columns.flatMap((column, i) =>
    holds(stored[column], values[i]!) ? [] : [i],
  );
  if (!changed.length) return false;
  statement(
    store,
    `UPDATE ${table} SET ${changed.map((i) => `${columns[i]}=?`).join()} WHERE id=?`,
  ).run(...changed.map((i) => values[i]!), stored.id as number);
  return true;
}

/** The parts of a link that its row holds, in the row's order. */
export const linkRow = (
  store: NumberedStore,
  key: number,
  link: {
    kind: string;
    targetName: string;
    range: { start: number; end: number };
    data?: Json;
  },
  ends: { source: number | null; target: number | null; state: number },
  id: Buffer | null,
): SQLInputValue[] => [
  key,
  ends.source,
  ends.target,
  wordNumber(store, link.kind),
  ends.state,
  link.range.start,
  link.range.end,
  textColumn(link.targetName),
  jsonColumn(link.data),
  id,
];

/** The file's number, with its text and what it was read as stored under it.
 * Text already there is not written again. */
export function writeFile(store: NumberedStore, file: GraphFile): number {
  const path = textColumn(file.path);
  const text = textColumn(file.text);
  const version = textColumn(file.version);
  const { hash } = file;
  const module = wordNumber(store, file.module);
  const known = statement(store, "SELECT * FROM file WHERE path=?").get(path);
  if (!known) {
    const id = newFileNumber(
      Number(
        statement(
          store,
          "INSERT INTO file(path,module,hash,version) VALUES (?,?,?,?)",
        ).run(path, module, hash, version).lastInsertRowid,
      ),
    );
    statement(store, "INSERT INTO source VALUES (?,?)").run(id, text);
    return id;
  }
  const id = Number(known.id);
  updateRow(store, "file", ["module", "hash", "version"], known, [
    module,
    hash,
    version,
  ]);
  if (known.hash !== hash)
    statement(store, "UPDATE source SET text=? WHERE id=?").run(text, id);
  return id;
}
