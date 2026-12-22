// SPDX-License-Identifier: MIT
// The parsed files of an index that has not finished. They answer while its
// analysis runs, the analysis reads them, and they outlive a run that was
// stopped, so the next one parses only what changed.
import type {
  Diagnostic,
  GraphFile,
  Json,
  LinkDraft,
  ParseResult,
  SymbolDraft,
} from "../types.js";
import { firstKey } from "./keys.js";
import { insertSymbols, resultRow } from "./rows.js";
import { indexParsed } from "./schema.js";
import { statement, write, writeFile, type NumberedStore } from "./store.js";
import { textColumn, textOf } from "./text.js";

/** What a file was parsed from. */
export type ParsedFrom = Pick<
  GraphFile,
  "path" | "hash" | "module" | "version"
>;

/** Writes one file as it was parsed, in place of an earlier parse of it. */
export function writeParsedFile(store: NumberedStore, file: GraphFile): void {
  write(store, () => {
    const id = writeFile(store, file);
    removeParse(store, id);
    insertSymbols(store, "parsed_symbol", id, file);
    statement(store, "INSERT INTO parsed_file VALUES (?,?,?,?,?,?)").run(
      ...resultRow(id, file),
      JSON.stringify(file.result.links),
    );
    return file.result.symbols.length + 1;
  });
}
function removeParse(store: NumberedStore, id: number): void {
  const removed = statement(store, "DELETE FROM parsed_file WHERE id=?").run(
    id,
  );
  if (removed.changes)
    statement(store, "DELETE FROM parsed_symbol WHERE id>=? AND id<?").run(
      firstKey(id),
      firstKey(id + 1),
    );
}

/** Builds what queries find parsed symbols through, once they are written. */
export function finishParsedFiles(store: NumberedStore): void {
  write(store, () => {
    indexParsed(store.db);
    return 0;
  });
}

/**
 * Goes through the files a stopped run left, by number: `keep` says whether
 * one is still what it was parsed from. The others are removed, so a changed
 * file is parsed again and a deleted one is gone.
 */
export function keepParsedFiles(
  store: NumberedStore,
  keep: (file: ParsedFrom) => boolean,
): void {
  const page = statement(
    store,
    `SELECT f.id,f.path,f.hash,f.version,w.text AS module,p.id AS parsed
     FROM file f JOIN word w ON w.id=f.module LEFT JOIN parsed_file p ON p.id=f.id
     WHERE f.id>? ORDER BY f.id LIMIT 500`,
  );
  for (let after = 0; ; ) {
    const rows = page.all(after);
    if (!rows.length) return;
    for (const row of rows) {
      after = Number(row.id);
      const from: ParsedFrom = {
        path: textOf(row.path),
        hash: row.hash as string,
        module: textOf(row.module),
        version: textOf(row.version),
      };
      if (row.parsed !== null && keep(from)) continue;
      write(store, () => {
        removeParse(store, after);
        for (const table of ["source", "file"])
          statement(store, `DELETE FROM ${table} WHERE id=?`).run(after);
        return 2;
      });
    }
  }
}

/** A parsed file as it was written, while its index has not finished. */
export function parsedFile(
  store: NumberedStore,
  path: string,
): GraphFile | undefined {
  const row = statement(
    store,
    `SELECT f.id,s.text,f.hash,w.text AS module,f.version,p.status,p.failure,p.diagnostics,p.facts,p.links
     FROM file f JOIN parsed_file p ON p.id=f.id JOIN source s ON s.id=f.id JOIN word w ON w.id=f.module
     WHERE f.path=?`,
  ).get(textColumn(path));
  if (!row) return undefined;
  const result: ParseResult = {
    status: row.status as ParseResult["status"],
    diagnostics: JSON.parse(row.diagnostics as string) as Diagnostic[],
    symbols: parsedSymbols(store, Number(row.id)),
    links: JSON.parse(row.links as string) as LinkDraft[],
  };
  if (row.failure !== null)
    result.failureKind = row.failure as NonNullable<ParseResult["failureKind"]>;
  if (row.facts !== null) result.data = JSON.parse(row.facts as string) as Json;
  return {
    path,
    text: textOf(row.text),
    hash: row.hash as string,
    module: textOf(row.module),
    version: textOf(row.version),
    result,
  };
}
const parsedSymbols = (store: NumberedStore, id: number): SymbolDraft[] =>
  statement(
    store,
    `SELECT s.key,s.name,w.text AS kind,s.identity,s.start,s.stop,s.data
     FROM parsed_symbol s JOIN word w ON w.id=s.kind WHERE s.id>=? AND s.id<? ORDER BY s.id`,
  )
    .all(firstKey(id), firstKey(id + 1))
    .map((row) => ({
      key: textOf(row.key),
      name: textOf(row.name),
      kind: textOf(row.kind),
      identity: textOf(row.identity ?? row.name),
      range: { start: row.start as number, end: row.stop as number },
      ...(row.data === null
        ? {}
        : { data: JSON.parse(row.data as string) as Json }),
    }));
