// SPDX-License-Identifier: MIT
// The rows of one file's symbols and links, and of its result without them.
import type { SQLInputValue } from "node:sqlite";
import { fileSymbols } from "../identity.js";
import type { GraphFile, Json } from "../types.js";
import { idBytes, symbolKey } from "./keys.js";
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

/** Writes a file's symbols and returns their rows' keys by symbol key. */
export function insertSymbols(
  store: NumberedStore,
  table: "symbol" | "parsed_symbol",
  id: number,
  file: GraphFile,
): Map<string, number> {
  const keys = new Map<string, number>();
  const rows = fileSymbols(store.projectId, file).map((symbol, position) => {
    const key = symbolKey(id, position);
    keys.set(symbol.key, key);
    return [
      key,
      idBytes(symbol.id),
      textColumn(symbol.name),
      symbol.identity === symbol.name ? null : textColumn(symbol.identity),
      wordNumber(store, symbol.kind),
      symbol.range.start,
      symbol.range.end,
      symbol.ordinal,
      textColumn(symbol.key),
      jsonColumn(symbol.data),
    ];
  });
  insertRows(store, table, 10, rows);
  return keys;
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
