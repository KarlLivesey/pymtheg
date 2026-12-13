// SPDX-License-Identifier: MIT
/** Local originals are advisory. A gate and its scores always describe the
 * stored design, so no local path or file state goes in a checkpoint. */
import { hash } from "node:crypto";
import { readSourceBytes, SourceReadError } from "../shared/source-read.js";
import { importFile } from "./attachments.js";
import { inventoryOf, inventoryPath } from "./folder-source.js";
import type { sourceRegistry } from "./import-merge.js";
import { architectureLimits } from "./limits.js";

type Source = ReturnType<typeof sourceRegistry>["sources"][number];
export type OriginalState = "unchanged" | "changed" | "unavailable";

/** A browser selection gives only a folder name. Never use that name or
 * a custom display label to guess where a document came from. */
function location(source: Source, read: (path: string) => string) {
  if (source.kind !== "folder" || source.id.startsWith("upload:")) return;
  try {
    const path = inventoryPath(source.id);
    if (!source.documents.some((d) => d.path === path)) return;
    return inventoryOf({ path, text: read(path) }).source;
  } catch {
    // Old and incomplete inventories may have no recorded location.
    return;
  }
}

async function originalState(
  root: string,
  source: string,
  sourceId: string,
  document: Source["documents"][number],
  signal: AbortSignal,
): Promise<OriginalState> {
  try {
    const path = document.sourcePath ?? document.path;
    const file = await importFile(root, { source, sourceId, path });
    if (!("file" in file)) return "unavailable";
    // Imports decode UTF-8 without replacing bytes or dropping the BOM.
    const bytes = await readSourceBytes(
      file.file,
      signal,
      architectureLimits.documentBytes,
    );
    return hash("sha256", bytes, "hex") === document.baselineHash
      ? "unchanged"
      : "changed";
  } catch (error) {
    signal.throwIfAborted();
    // An original now over the import limit cannot match the saved text.
    return error instanceof SourceReadError && error.kind === "too-large"
      ? "changed"
      : "unavailable";
  }
}

/** Read only files used in this review, once across gates and targets.
 * Where several imports supply a document, report any change and only
 * claim unchanged if every original matched its last import. */
export async function reviewSources(
  root: string,
  sources: readonly Source[],
  read: (path: string) => string,
  paths: ReadonlySet<string>,
  signal = new AbortController().signal,
) {
  const states = new Map<string, OriginalState>();
  for (const source of sources) {
    if (source.private) continue;
    const documents = source.documents.filter((d) => paths.has(d.path));
    if (!documents.length) continue;
    const folder = location(source, read);
    for (const document of documents) {
      signal.throwIfAborted();
      const previous = states.get(document.path);
      if (previous === "changed") continue;
      const state = folder
        ? await originalState(root, folder, source.id, document, signal)
        : "unavailable";
      if (previous !== "unavailable" || state === "changed")
        states.set(document.path, state);
    }
  }
  return states;
}
