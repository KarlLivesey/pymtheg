// SPDX-License-Identifier: MIT
// Files by what their facts are about. A file's data can say something under
// a key (`ParseResult.data.keyed`), such as what it hands to a function of
// another file; these rows find every file that does.
import { compare } from "../identity.js";
import type { GraphFile } from "../types.js";
import { insertRows } from "./rows.js";
import { statement, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

/** Makes a file, by its number, findable by the keys its facts are under. */
export function writeFactKeys(
  store: NumberedStore,
  id: number,
  { result }: GraphFile,
): void {
  const { keyed } = (result.data ?? {}) as { keyed?: Record<string, unknown> };
  insertRows(
    store,
    "fact_key",
    2,
    Object.keys(keyed ?? {}).map((key) => [textColumn(key), id]),
  );
}
export function removeFactKeys(store: NumberedStore, id: number): void {
  statement(store, "DELETE FROM fact_key WHERE file=?").run(id);
}

/** The files of a module whose facts say something under one of these keys,
 * in the paths' order. */
export function filesWithFacts(
  store: NumberedStore,
  module: string,
  keys: readonly string[],
): string[] {
  const files = statement(
    store,
    `SELECT f.path FROM fact_key k JOIN file f ON f.id=k.file
     JOIN word w ON w.id=f.module WHERE k.key=? AND w.text=?`,
  );
  const paths = keys.flatMap((key) =>
    files
      .all(textColumn(key), textColumn(module))
      .map((row) => textOf(row.path)),
  );
  return [...new Set(paths)].sort(compare);
}
