// SPDX-License-Identifier: MIT
// Edits of a finished graph, one file at a time. A file's rows are compared
// with what its analysis gives now and only what differs is written. A symbol
// that is still there keeps its number, so links to it stay; links to one that
// is gone are found through the target indexes and opened. What links point to
// is decided afterwards (decisions.ts), for this file and for those that
// changed with it: until then a link that says what it said keeps its target.
import type { SQLInputValue } from "node:sqlite";
import { validateFile } from "../store-files.js";
import type { GraphFile } from "../types.js";
import { openLink, removeLinks } from "./decisions.js";
import {
  addedLinkKey,
  fileOfRow,
  firstKey,
  parsedLinkKey,
  symbolKey,
} from "./keys.js";
import {
  freeKeys,
  holds,
  insertRows,
  linkRow,
  resultRow,
  symbolColumns,
  symbolRows,
  updateRow,
  writeFile,
} from "./rows.js";
import { fileNumber, statement, write, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

type Row = Record<string, unknown>;
const symbolsOf = (store: NumberedStore, file: number): Row[] =>
  statement(store, "SELECT * FROM symbol WHERE id>=? AND id<?").all(
    firstKey(file),
    firstKey(file + 1),
  );

/** Writes one analysed file in place of what is stored of it, if anything. */
export function replaceFile(
  store: NumberedStore,
  file: GraphFile,
  parseFailed = false,
): void {
  write(store, () => {
    validateFile(file);
    return writeFacts(store, file, parseFailed);
  });
}

/** Writes a file that was at `from`. It keeps its number and its symbols
 * theirs, but the ids of all it holds change with its path. */
export function renameFile(
  store: NumberedStore,
  from: string,
  file: GraphFile,
  parseFailed = false,
): void {
  write(store, () => {
    validateFile(file);
    const known = fileNumber(store, from);
    if (known === undefined) throw Error("Renamed a file not in the graph");
    if (from !== file.path) {
      removeRows(store, file.path);
      statement(store, "UPDATE file SET path=? WHERE id=?").run(
        textColumn(file.path),
        known,
      );
    }
    return writeFacts(store, file, parseFailed) + 1;
  });
}

/** Removes a file; links to its symbols are open again. */
export function removeFile(store: NumberedStore, path: string): void {
  write(store, () => removeRows(store, path));
}
function removeRows(store: NumberedStore, path: string): number {
  const file = fileNumber(store, path);
  if (file === undefined) return 0;
  const symbols = symbolsOf(store, file);
  removeSymbols(store, symbols);
  const links = statement(store, "SELECT id FROM link WHERE id>=? AND id<?")
    .all(firstKey(file), firstKey(file + 1))
    .map((row) => Number(row.id));
  removeLinks(store, links);
  for (const table of ["result", "source", "file"])
    statement(store, `DELETE FROM ${table} WHERE id=?`).run(file);
  store.changedFiles?.add(file);
  return symbols.length + links.length + 1;
}

function writeFacts(
  store: NumberedStore,
  file: GraphFile,
  parseFailed: boolean,
): number {
  const { status, failureKind, symbols, links } = file.result;
  const id = writeFile(store, file);
  const { keys, removed, renamed, written } = writeSymbols(store, id, file);
  // Nothing links to a failed file, and nothing is added to one.
  const failed = status === "failed";
  if (failed) openLinksTo(store, keys.values());
  removeLinks(
    store,
    statement(store, "SELECT id,source FROM link WHERE id>=? AND id<?")
      .all(addedLinkKey(id, 0), firstKey(id + 1))
      .filter(
        ({ source }) => failed || renamed || removed.has(Number(source ?? -1)),
      )
      .map((row) => Number(row.id)),
  );
  const moved = writeLinks(store, id, links, keys, removed);
  const cacheable = parseFailed && failed && failureKind !== "transient";
  const result = resultRow(id, file, Number(cacheable), symbols.length);
  const stored = statement(store, "SELECT * FROM result WHERE id=?").get(id);
  if (stored)
    updateRow(store, "result", RESULT_COLUMNS, stored, result.slice(1));
  else insertRows(store, "result", 7, [result]);
  store.changedFiles?.add(id);
  return written + moved + 1;
}
const RESULT_COLUMNS = [
  "status",
  "failure",
  "parse_failed",
  "symbols",
  "diagnostics",
  "facts",
];

/** What makes a symbol the same one after an edit: with its file's path and
 * module, all that its public id is made of. */
const sameSymbol = (row: Row) =>
  JSON.stringify([
    row.kind,
    textOf(row.identity ?? row.name),
    Number(row.ordinal),
  ]);

/** Writes a file's symbols. Gives their numbers by symbol key, the numbers of
 * those that are gone, and whether the others' public ids changed. */
function writeSymbols(store: NumberedStore, id: number, file: GraphFile) {
  const stored = new Map(
    symbolsOf(store, id).map((row) => [sameSymbol(row), row]),
  );
  const wanted = symbolRows(store, file).map(({ key, values }) => {
    const named = Object.fromEntries(
      symbolColumns.map((column, i) => [column, values[i]]),
    );
    const row = stored.get(sameSymbol(named));
    stored.delete(sameSymbol(named));
    return { key, values, row };
  });
  const gone = [...stored.values()];
  const kept = wanted.flatMap(({ row }): Row[] => (row ? [row] : []));
  const renamed = wanted.some(
    ({ row, values }) => row && !holds(row.public, values[0]!),
  );
  if (renamed)
    openLinksTo(
      store,
      kept.map((row) => Number(row.id)),
      id,
    );
  removeSymbols(store, gone);
  if (renamed || gone.length) store.numbers.symbol.clear();
  const free = freeKeys(
    symbolKey(id, 0),
    kept.map((row) => Number(row.id)),
  );
  const keys = new Map<string, number>();
  const added: SQLInputValue[][] = [];
  let written = gone.length;
  for (const { key, values, row } of wanted) {
    const number = row ? Number(row.id) : free();
    keys.set(key, symbolKey(id, number - firstKey(id)));
    if (!row) added.push([number, ...values]);
    else if (updateRow(store, "symbol", symbolColumns, row, values)) written++;
  }
  insertRows(store, "symbol", 11, added);
  const data = symbolColumns.indexOf("data");
  for (const { key, values, row } of wanted)
    writeNote(store, keys.get(key)!, row?.data ?? null, values[data]!);
  const removed = new Set(gone.map((row) => Number(row.id)));
  return { keys, removed, renamed, written: written + added.length };
}
function removeSymbols(store: NumberedStore, rows: readonly Row[]): void {
  openLinksTo(
    store,
    rows.map((row) => Number(row.id)),
  );
  for (const row of rows) {
    writeNote(store, Number(row.id), row.data, null);
    statement(store, "DELETE FROM symbol WHERE id=?").run(Number(row.id));
  }
  store.numbers.symbol.clear();
}

/** The note in a symbol's stored data, as JSON; null for none. */
function noteOf(data: unknown): string | null {
  if (typeof data !== "string" || !data.includes('"doc":')) return null;
  const { doc } = JSON.parse(data) as { doc?: unknown };
  return JSON.stringify(doc ?? null);
}
/** Makes the notes index hold a symbol's note as `after` has it. */
function writeNote(
  store: NumberedStore,
  symbol: number,
  before: unknown,
  after: unknown,
): void {
  if (before === after) return;
  const [old, now] = [noteOf(before) ?? "null", noteOf(after) ?? "null"];
  if (old === now) return;
  if (old !== "null")
    statement(store, "DELETE FROM note WHERE rowid=?").run(symbol);
  if (now !== "null")
    statement(
      store,
      "INSERT INTO note(rowid,doc) SELECT id,json_extract(data,'$.doc') FROM symbol WHERE id=?",
    ).run(symbol);
}

/** Opens the links to these symbols, but for those `within` a file: a set
 * loses the member and is open when it was the last target. */
function openLinksTo(
  store: NumberedStore,
  symbols: Iterable<number>,
  within?: number,
): void {
  const found = (sql: string, symbol: number) =>
    statement(store, sql)
      .all(symbol)
      .map((row) => Number(row.link))
      .filter((link) => fileOfRow(link) !== within);
  for (const symbol of symbols) {
    for (const link of found(
      "SELECT id AS link FROM link WHERE target=?",
      symbol,
    )) {
      statement(store, "UPDATE link SET target=NULL,state=0 WHERE id=?").run(
        link,
      );
      store.changedFiles?.add(fileOfRow(link));
    }
    for (const link of found(
      "SELECT link FROM candidate WHERE symbol=?",
      symbol,
    )) {
      statement(store, "DELETE FROM candidate WHERE link=? AND symbol=?").run(
        link,
        symbol,
      );
      statement(
        store,
        `UPDATE link SET state=0 WHERE id=?1 AND NOT EXISTS (SELECT 1 FROM candidate WHERE link=?1)
           AND NOT EXISTS (SELECT 1 FROM library_use WHERE link=?1)`,
      ).run(link);
      store.changedFiles?.add(fileOfRow(link));
    }
  }
}

/** The columns that say what a link is, then where it is written. */
const LINK_COLUMNS = ["source", "kind", "name", "data", "start", "stop"];
/**
 * Writes a file's parsed links. A link's number is its place in the result,
 * as its public id is. One that says what was stored there keeps its decision;
 * any other is open.
 */
function writeLinks(
  store: NumberedStore,
  file: number,
  links: GraphFile["result"]["links"],
  keys: ReadonlyMap<string, number>,
  removed: ReadonlySet<number>,
): number {
  const stored = statement(
    store,
    "SELECT * FROM link WHERE id>=? AND id<? ORDER BY id",
  ).all(firstKey(file), addedLinkKey(file, 0));
  const added: SQLInputValue[][] = [];
  let written = 0;
  links.forEach((link, position) => {
    const source = link.sourceKey === null ? null : keys.get(link.sourceKey)!;
    const values = linkRow(
      store,
      parsedLinkKey(file, position),
      link,
      { source, target: null, state: 0 },
      null,
    );
    const row = stored[position];
    if (!row) {
      added.push(values);
      return;
    }
    const wanted = [1, 3, 7, 8, 5, 6].map((at) => values[at]!);
    const same =
      !removed.has(Number(row.source ?? -1)) &&
      LINK_COLUMNS.slice(0, 4).every((column, i) =>
        holds(row[column], wanted[i]!),
      );
    if (!same) openLink(store, Number(row.id));
    const changed = same
      ? updateRow(store, "link", LINK_COLUMNS, row, wanted)
      : updateRow(store, "link", [...LINK_COLUMNS, "target", "state"], row, [
          ...wanted,
          null,
          0,
        ]);
    if (changed) written++;
  });
  insertRows(store, "link", 10, added);
  const extra = stored.slice(links.length).map((row) => Number(row.id));
  removeLinks(store, extra);
  return written + added.length + extra.length;
}
