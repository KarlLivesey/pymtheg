// SPDX-License-Identifier: MIT
// A file's analysed rows, each written once. Its links are written with it
// where they are decided already (decided-files.ts), or else wait for their
// decisions (held-links.ts).
import { validateFile } from "../store-files.js";
import type { GraphFile } from "../types.js";
import { count } from "../work.js";
import { insertLinks } from "./decisions.js";
import { holdLinks } from "./held-links.js";
import { writeFactKeys } from "./fact-keys.js";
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
    const decided = store.decided?.files.get(file.path);
    const rows = insertSymbols(store, "symbol", id, file, decided?.symbols);
    let linked = 0;
    if (decided) {
      const { links: decisions, added } = decided;
      linked = insertLinks(store, id, links, rows, decisions, added);
      store.decided!.files.delete(file.path);
      count("store.filesWrittenLinked");
    } else holdLinks(store, id, links);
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
    writeFactKeys(store, id, file);
    return symbols.length + linked + 1;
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
