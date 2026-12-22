// SPDX-License-Identifier: MIT
// A file's analysed rows, each written once: its links are open until their
// decisions set what they point to.
import { validateFile } from "../store-files.js";
import type { GraphFile } from "../types.js";
import { parsedLinkKey } from "./keys.js";
import {
  insertRows,
  insertSymbols,
  linkRow,
  resultRow,
  writeFile,
} from "./rows.js";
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
    const keys = insertSymbols(store, "symbol", id, file);
    insertRows(
      store,
      "link",
      10,
      links.map((link, position) =>
        linkRow(
          store,
          parsedLinkKey(id, position),
          link,
          {
            source: link.sourceKey === null ? null : keys.get(link.sourceKey)!,
            target: null,
            state: 0,
          },
          null,
        ),
      ),
    );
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
    return symbols.length + links.length + 1;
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
