// SPDX-License-Identifier: MIT
// A file's analysed rows, each written once. Its links wait for their
// decisions (held-links.ts).
import { validateFile } from "../store-files.js";
import type { GraphFile } from "../types.js";
import { holdLinks } from "./held-links.js";
import { insertSymbols, resultRow, writeFile } from "./rows.js";
import { indexSymbolIds } from "./schema.js";
import { statement, write, type NumberedStore } from "./store.js";

/**
 * Writes one analysed file of a first index. `parseFailed` marks a failure
 * that belongs to the text, so the same text need not be parsed again.
 */
export function writeAnalysedFile(
  store: NumberedStore,
  file: GraphFile,
  parseFailed = false,
): void {
  write(store, () => {
    validateFile(file);
    const { status, failureKind, symbols, links } = file.result;
    const id = writeFile(store, file);
    insertSymbols(store, "symbol", id, file);
    holdLinks(store, id, links);
    statement(store, "INSERT INTO result VALUES (?,?,?,?,?,?,?)").run(
      ...resultRow(
        id,
        file,
        Number(
          parseFailed && status === "failed" && failureKind !== "transient",
        ),
        symbols.length,
      ),
    );
    return symbols.length + 1;
  });
}

/** Builds what decisions find their targets through, once every file is
 * written; from here on this connection reads the analysed files. */
export function finishAnalysedFiles(store: NumberedStore): void {
  write(store, () => {
    indexSymbolIds(store.db);
    return 0;
  });
  store.readsAnalysed = true;
}
