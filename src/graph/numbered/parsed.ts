// SPDX-License-Identifier: MIT
// The parsed files of an index that has not finished. They answer while its
// analysis runs, the analysis reads them, and they outlive a run that was
// stopped, so the next one parses only what changed.
import type { GraphFile } from "../types.js";
import { firstKey } from "./keys.js";
import { insertSymbols, resultRow, writeFile } from "./rows.js";
import { indexParsed } from "./schema.js";
import { statement, write, type NumberedStore } from "./store.js";
import { textOf } from "./text.js";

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
 * file is parsed again and a deleted one is gone. Those already analysed stay.
 */
export function keepParsedFiles(
  store: NumberedStore,
  keep: (file: ParsedFrom) => boolean,
): void {
  const page = statement(
    store,
    `SELECT f.id,f.path,f.hash,f.version,w.text AS module,p.id AS parsed
     FROM file f JOIN word w ON w.id=f.module LEFT JOIN parsed_file p ON p.id=f.id
     WHERE f.id>? AND f.id NOT IN (SELECT id FROM result) ORDER BY f.id LIMIT 500`,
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
