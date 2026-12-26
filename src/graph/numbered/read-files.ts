// SPDX-License-Identifier: MIT
// Reads of a graph's files: their records and what their analysis gave, as
// written, before any decision.
import { compare } from "../identity.js";
import { leftOutOf } from "../left-out.js";
import * as storedFiles from "../store-files.js";
import type {
  Diagnostic,
  FactsText,
  FailedFile,
  GraphFile,
  ParseResult,
  ResolutionFile,
} from "../types.js";
import {
  analysedLinkDrafts,
  analysedLinks,
  analysedSymbols,
  draftObjects,
  type Draft,
} from "./link-rows.js";
import { dataOf, fileKeys, pathsOf, read, type Rows } from "./read.js";
import { fileNumber, statement, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

type Row = Record<string, unknown>;
const orderedPaths = (paths: readonly string[]) =>
  [...new Set(paths)].sort(compare);

/** A file's record and result, without its text, symbols and links. */
const fileRow = (store: NumberedStore, rows: Rows, path: string) =>
  statement(
    store,
    `SELECT f.id,f.path,f.hash,f.version,m.text AS module,r.status,r.failure,r.diagnostics,r.facts
     FROM file f JOIN ${rows.result} r ON r.id=f.id JOIN word m ON m.id=f.module WHERE f.path=?`,
  ).get(textColumn(path));
const failureOf = (failure: unknown) =>
  failure === null
    ? {}
    : { failureKind: failure as NonNullable<ParseResult["failureKind"]> };
const statusOf = (row: Row) => row.status as ParseResult["status"];

/** A file's symbols as analysed, and its links as `links` reads them. */
function draftsOf<Link>(
  store: NumberedStore,
  rows: Rows,
  file: number,
  linksOf: (
    ...of: [NumberedStore, Rows, number, (symbol: number) => string]
  ) => Link[],
) {
  const symbols = analysedSymbols(store, rows, file);
  const keyOf = (symbol: number) => symbols.get(symbol)!.fields.key;
  const links = linksOf(store, rows, file, keyOf);
  return { symbols: [...symbols.values()], links };
}
function resultOf(
  store: NumberedStore,
  rows: Rows,
  row: Row,
  light: boolean,
  kinds?: readonly string[],
): ParseResult {
  const { symbols, links } = light
    ? { symbols: [], links: [] }
    : draftsOf(store, rows, Number(row.id), (...of) =>
        analysedLinkDrafts(...of, kinds),
      );
  return {
    status: statusOf(row),
    ...failureOf(row.failure),
    diagnostics: JSON.parse(row.diagnostics as string) as Diagnostic[],
    symbols: draftObjects(symbols),
    links,
    ...dataOf(row.facts),
  };
}
/** The same result as JSON text, taking what is stored as JSON as it is. */
function resultText(store: NumberedStore, rows: Rows, row: Row): string {
  const { symbols, links } = draftsOf(
    store,
    rows,
    Number(row.id),
    analysedLinks,
  );
  const withData = (fields: object, data: unknown) => {
    const text = JSON.stringify(fields);
    return data === null
      ? text
      : `${text.slice(0, -1)},"data":${data as string}}`;
  };
  const list = (drafts: readonly Draft<object>[]) =>
    drafts.map(({ fields, data }) => withData(fields, data)).join(",");
  const head = JSON.stringify({
    status: row.status,
    ...failureOf(row.failure),
  });
  return `${head.slice(0, -1)},"diagnostics":${row.diagnostics as string},"symbols":[${list(symbols)}],"links":[${list(links)}]${
    row.facts === null ? "" : `,"data":${row.facts as string}`
  }}`;
}
function fileAt(
  store: NumberedStore,
  rows: Rows,
  path: string,
  light = false,
  kinds?: readonly string[],
): GraphFile | undefined {
  const row = fileRow(store, rows, path);
  if (!row) return undefined;
  const source = statement(store, "SELECT text FROM source WHERE id=?");
  return {
    path,
    text: textOf(source.get(row.id!)!.text),
    hash: row.hash as string,
    module: textOf(row.module),
    version: textOf(row.version),
    result: resultOf(store, rows, row, light, kinds),
  };
}
const filesOf = (
  store: NumberedStore,
  paths: (rows: Rows) => readonly string[],
  light = false,
  kinds?: readonly string[],
): GraphFile[] =>
  read(store, (rows) =>
    orderedPaths(paths(rows)).flatMap(
      (path) => fileAt(store, rows, path, light, kinds) ?? [],
    ),
  );
export const getFile = (
  store: NumberedStore,
  path: string,
): GraphFile | undefined => read(store, (rows) => fileAt(store, rows, path));
export const files = (store: NumberedStore): GraphFile[] =>
  filesOf(store, (rows) => pathsOf(store, rows));
export const filesAt = (
  store: NumberedStore,
  paths: readonly string[],
  linkKinds?: readonly string[],
): GraphFile[] => filesOf(store, () => paths, false, linkKinds);
/** `filesAt` without each result's symbols and links. */
export const lightFilesAt = (
  store: NumberedStore,
  paths: readonly string[],
): GraphFile[] => filesOf(store, () => paths, true);

/** Each path's module and result, the result as JSON text. */
export const factsTextAt = (
  store: NumberedStore,
  paths: readonly string[],
): FactsText[] =>
  read(store, (rows) =>
    orderedPaths(paths).flatMap((path) => {
      const row = fileRow(store, rows, path);
      return row
        ? {
            path,
            module: textOf(row.module),
            result: resultText(store, rows, row),
          }
        : [];
    }),
  );
export const resolutionFiles = (
  store: NumberedStore,
  linkKinds: readonly string[],
  paths?: readonly string[],
): ResolutionFile[] =>
  read(store, (rows) =>
    // In SQLite's order, which is that of the paths' UTF-8 bytes.
    (paths
      ? [...new Set(paths)].sort((a, b) =>
          Buffer.compare(Buffer.from(a), Buffer.from(b)),
        )
      : pathsOf(store, rows)
    ).flatMap((path) => {
      const row = fileRow(store, rows, path);
      if (!row) return [];
      const file = Number(row.id);
      const keys = new Map(
        statement(
          store,
          `SELECT id,key FROM ${rows.symbol} WHERE id>=? AND id<?`,
        )
          .all(...fileKeys(file))
          .map((symbol) => [Number(symbol.id), textOf(symbol.key)]),
      );
      const keyOf = (symbol: number) => keys.get(symbol)!;
      return {
        path,
        module: textOf(row.module),
        result: {
          status: statusOf(row),
          diagnostics: JSON.parse(row.diagnostics as string) as Diagnostic[],
          links: analysedLinkDrafts(store, rows, file, keyOf, linkKinds),
          ...dataOf(row.facts),
        },
      };
    }),
  );

/** What a stored file is, without its text or what its analysis gave. */
export const fileInventory = (store: NumberedStore, path?: string) =>
  read(store, (rows) =>
    statement(
      store,
      `SELECT f.path,f.hash,m.text AS module,f.version,r.status,r.failure,
         ${leftOutOf("r.diagnostics")} AS leftOut,
         json_extract(r.diagnostics,'$[0]') AS diagnostic,${rows.analysed ? "r.parse_failed" : "0"} AS cacheable
       FROM file f JOIN ${rows.result} r ON r.id=f.id JOIN word m ON m.id=f.module
       ${path === undefined ? "" : "WHERE f.path=?"} ORDER BY f.path`,
    )
      .all(...(path === undefined ? [] : [textColumn(path)]))
      .map((row) => ({
        path: textOf(row.path),
        hash: row.hash as string,
        module: textOf(row.module),
        version: textOf(row.version),
        status: statusOf(row),
        failureKind: row.failure as string | null,
        diagnostic:
          row.diagnostic === null
            ? null
            : (JSON.parse(row.diagnostic as string) as Diagnostic),
        ...(row.leftOut !== null && { leftOut: row.leftOut as string }),
        cacheable: !!row.cacheable,
      })),
  );
export const fileSummaries = (store: NumberedStore) =>
  read(store, (rows) =>
    statement(
      store,
      `SELECT f.path,m.text AS module,r.status,f.hash,f.version
       FROM file f JOIN ${rows.result} r ON r.id=f.id JOIN word m ON m.id=f.module`,
    )
      .all()
      .map((row) => ({
        path: textOf(row.path),
        module: textOf(row.module),
        status: statusOf(row),
        hash: row.hash as string,
        version: textOf(row.version),
      }))
      .sort((a, b) => compare(a.path, b.path)),
  );
export const isParseFailure = (store: NumberedStore, path: string): boolean =>
  !!fileInventory(store, path)[0]?.cacheable;
export const failedFiles = (store: NumberedStore): FailedFile[] =>
  read(store, (rows) =>
    orderedPaths(pathsOf(store, rows, "failed")).map((path) => {
      const row = fileRow(store, rows, path)!;
      const [first] = JSON.parse(row.diagnostics as string) as Diagnostic[];
      return {
        path,
        language: textOf(row.module),
        reason: first!.message,
        ...(first!.range === undefined ? {} : { range: first!.range }),
      };
    }),
  );

export const fileSnapshot = (
  store: NumberedStore,
  path: string,
): { text: string; hash: string } | undefined =>
  read(store, () => {
    const row = statement(
      store,
      "SELECT s.text,f.hash FROM file f JOIN source s ON s.id=f.id WHERE f.path=?",
    ).get(textColumn(path));
    return row && { text: textOf(row.text), hash: row.hash as string };
  });
export const hasFile = (store: NumberedStore, path: string): boolean =>
  read(store, () => fileNumber(store, path) !== undefined);
export const hasFilesUnder = (store: NumberedStore, folder: string): boolean =>
  read(
    store,
    () =>
      !!statement(
        store,
        `SELECT 1 FROM file ${folder ? "WHERE path>=? AND path<?" : ""} LIMIT 1`,
      ).get(...(folder ? [folder + "/", folder + "0"] : [])),
  );

/** The context files are kept as in the store in use. */
export { contexts, selectedContexts } from "../store-today.js";
export const namingContexts = (store: NumberedStore) =>
  read(store, () => storedFiles.namingContexts(store.db));
export const contextInventory = (store: NumberedStore) =>
  read(store, () => storedFiles.contextInventory(store.db));
