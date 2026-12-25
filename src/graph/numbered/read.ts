// SPDX-License-Identifier: MIT
// What every read of a graph stored by number shares: which rows answer it,
// and one state of the database for all its statements.
import type { SQLInputValue, SQLOutputValue } from "node:sqlite";
import { parsedLinkIds } from "../identity.js";
import { GraphIndexTakenOver } from "../store-errors.js";
import { indexRunMark } from "../store-run-state.js";
import type { GraphLibrary, GraphSymbol, Json, ParseStatus } from "../types.js";
import { byPublicId } from "./schema.js";
import { fileOfKey, firstKey, idBytes } from "./keys.js";
import { isFinished } from "./run.js";
import { stopPoints } from "./stop-points.js";
import { statement, type NumberedStore } from "./store.js";
import { textOf } from "./text.js";

/**
 * The tables a read takes symbols and results from. Until a first index
 * finishes these are its parsed files, whose links nothing has decided; the
 * run itself reads its analysed files once they are all written.
 */
export interface Rows {
  readonly analysed: boolean;
  readonly symbol: "symbol" | "parsed_symbol";
  readonly result: "result" | "parsed_file";
  /** What this read has looked up by number: many rows name the same. */
  readonly files: Map<number, FileFacts>;
  readonly symbols: Map<number, SymbolFacts>;
  readonly libraries: Map<number, GraphLibrary>;
}
/** What a row's file says of it. */
export interface FileFacts {
  path: string;
  module: string;
  status: ParseStatus;
  /** The public ids of its parsed links, by position. */
  linkId: (position: number) => string;
}
/** What a link shows of a symbol at one of its ends. */
export interface SymbolFacts {
  id: string;
  key: string;
  status: ParseStatus;
}
export function rowsOf(store: NumberedStore): Rows {
  // A finished index stays finished.
  store.readsAnalysed ||= isFinished(store);
  const analysed = store.readsAnalysed;
  return {
    analysed,
    symbol: analysed ? "symbol" : "parsed_symbol",
    result: analysed ? "result" : "parsed_file",
    files: new Map(),
    symbols: new Map(),
    libraries: new Map(),
  };
}

/** Whether answers rest on syntax alone, as until a first index finishes. */
export const atSyntaxLevel = (store: NumberedStore): boolean =>
  !isFinished(store);

/** What a failed read is to throw: a run that another took the store from
 * may find rows of its own gone, whatever the failure then says. */
const ownRows = (store: NumberedStore, error: unknown): unknown =>
  store.run !== undefined && indexRunMark(store.db) !== store.run
    ? new GraphIndexTakenOver()
    : error;

/** Runs one read on one state of the database: a finish drops the parsed
 * files, and a transaction for each statement costs more than many of them. */
export function read<T>(store: NumberedStore, answer: (rows: Rows) => T): T {
  const letGo = holdState(store);
  try {
    return answer(rowsOf(store));
  } catch (error) {
    throw ownRows(store, error);
  } finally {
    letGo();
  }
}
/** `read` for an answer handed over piece by piece. */
export function* readEach<T>(
  store: NumberedStore,
  answer: (rows: Rows) => Iterable<T>,
): Generator<T, void, unknown> {
  const letGo = holdState(store);
  try {
    yield* answer(rowsOf(store));
  } catch (error) {
    throw ownRows(store, error);
  } finally {
    letGo();
  }
}
/**
 * Holds one state of the database until the function it gives is called.
 * Answers handed over piece by piece can overlap on one connection: they
 * share the state, and the last to end lets it go. Inside a transaction of
 * someone else's there is nothing to hold.
 */
export function holdState(store: NumberedStore): () => void {
  stopPoints.reached?.("read", store);
  store.readCheckpoint?.();
  if (!store.readers) {
    if (store.db.isTransaction) return () => {};
    statement(store, "BEGIN").run();
  }
  store.readers++;
  return () => {
    if (--store.readers === 0 && store.db.isTransaction)
      statement(store, "COMMIT").run();
  };
}

/** The number of a kind or module given by its text; none matches null. */
export const wordOf = "(SELECT id FROM word WHERE text=?)";
/** The numbers of kinds given as a JSON array. */
export const wordsOf =
  "(SELECT id FROM word WHERE text IN (SELECT value FROM json_each(?)))";

/** The keys of a file's rows, as the bounds of `id>=? AND id<?`. */
export const fileKeys = (file: number): [number, number] => [
  firstKey(file),
  firstKey(file + 1),
];

/** A stored JSON value as an object's `data`, absent where it is null. */
export const dataOf = (column: unknown): { data?: Json } =>
  column === null ? {} : { data: JSON.parse(column as string) as Json };

/** SQL for the public id of the symbol row `s`, null where there is none. */
export const symbolId = (s: string): string =>
  `CASE WHEN ${s}.id IS NOT NULL THEN 'symbol:'||lower(hex(${s}.public)) END`;
export const isSymbolId = (id: string): boolean =>
  /^symbol:[0-9a-f]{64}$/.test(id);
/** The key of a symbol by its public id. */
export function symbolAt(
  store: NumberedStore,
  rows: Rows,
  id: string,
): number | undefined {
  if (!isSymbolId(id)) return undefined;
  const row = statement(
    store,
    `SELECT id FROM ${rows.symbol} WHERE ${byPublicId}`,
  ).get(idBytes(id));
  return row && Number(row.id);
}

/** The symbols `s` named by a JSON array of public ids, in its order. */
export const symbolsNamed = (rows: Rows): string =>
  `json_each(?) named CROSS JOIN (SELECT *,substr(public,1,8) AS start8 FROM ${rows.symbol}) s
   ON s.start8=substr(unhex(substr(named.value,8)),1,8) AND s.public=unhex(substr(named.value,8))`;
export const idList = (ids: Iterable<string>): string =>
  JSON.stringify([...new Set(ids)].filter(isSymbolId).sort());

/** The value `find` gives for a number, looked up once. */
export function lookUp<T>(
  known: Map<number, T>,
  number: number,
  find: () => T,
): T {
  let value = known.get(number);
  if (value === undefined) known.set(number, (value = find()));
  return value;
}
/** The text of a kind or module, by its number. */
export const wordAt = (store: NumberedStore, number: unknown): string =>
  lookUp(store.words, Number(number), () =>
    textOf(
      statement(store, "SELECT text FROM word WHERE id=?").get(Number(number))!
        .text,
    ),
  );
/** The file that holds the row with this key. */
export function fileOf(
  store: NumberedStore,
  rows: Rows,
  key: number,
): FileFacts {
  const file = Math.floor(key / firstKey(1));
  return lookUp(rows.files, file, () => {
    const row = statement(
      store,
      `SELECT f.path,f.module,r.status FROM file f JOIN ${rows.result} r ON r.id=f.id WHERE f.id=?`,
    ).get(file)!;
    const path = textOf(row.path);
    const module = wordAt(store, row.module);
    return {
      path,
      module,
      status: row.status as ParseStatus,
      linkId: parsedLinkIds(store.projectId, module, path),
    };
  });
}

/** The file `f` and kind `k` of the symbols `s`, for a selection or an order
 * that names them; the symbols are gone through first. */
export const besideSymbols = `CROSS JOIN file f ON f.id=${fileOfKey("s.id")} CROSS JOIN word k ON k.id=s.kind`;
/** Whether the symbol `s` is a member that no declaration names: nobody looks
 * for it, and a declared one of its name comes before it. */
export const ANONYMOUS = "coalesce(json_extract(s.data,'$.anonymous'),0)";
/** Reads the symbols `where` selects, by public id unless told otherwise. */
export const selectSymbols = (
  store: NumberedStore,
  rows: Rows,
  where: string,
  values: SQLInputValue[],
  order = "s.public",
  joins = "",
): GraphSymbol[] =>
  statement(
    store,
    `SELECT ${symbolId("s")} AS publicId,s.id,s.key,s.name,s.identity,s.kind,s.start,s.stop,s.ordinal,s.data
       FROM ${rows.symbol} s ${joins} WHERE ${where} ORDER BY ${order}`,
  )
    .all(...values)
    .map((row): GraphSymbol => {
      const { path, module, status } = fileOf(store, rows, Number(row.id));
      return {
        ...symbolFields(store, row),
        ...dataOf(row.data),
        id: row.publicId as string,
        ordinal: Number(row.ordinal),
        file: path,
        module,
        status,
      };
    });
/** What its analysis gave of a symbol, but for its data. */
export const symbolFields = (
  store: NumberedStore,
  row: Record<string, unknown>,
) => ({
  key: textOf(row.key),
  name: textOf(row.name),
  kind: wordAt(store, row.kind),
  identity: textOf(row.identity ?? row.name),
  range: { start: Number(row.start), end: Number(row.stop) },
});
/** Runs a selection whose rows come as arrays, in the order of its columns:
 * for many rows that costs half as much as an object each. */
export function rowArrays(
  store: NumberedStore,
  sql: string,
  values: SQLInputValue[],
): SQLOutputValue[][] {
  const select = statement(store, sql);
  select.setReturnArrays(true);
  return select.all(...values) as unknown as SQLOutputValue[][];
}

/** The paths of the stored files, or of those with `status`. */
export const pathsOf = (
  store: NumberedStore,
  rows: Rows,
  status?: string,
): string[] =>
  statement(
    store,
    `SELECT f.path FROM file f JOIN ${rows.result} r ON r.id=f.id
     ${status === undefined ? "" : "WHERE r.status=?"} ORDER BY f.path`,
  )
    .all(...(status === undefined ? [] : [status]))
    .map((row) => textOf(row.path));
