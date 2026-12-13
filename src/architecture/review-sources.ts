// SPDX-License-Identifier: MIT
/** Local originals are advisory. A gate and its scores always describe the
 * stored design, so no local path or file state goes in a checkpoint. */
import { createHash } from "node:crypto";
import { readSourceChunks, SourceReadError } from "../shared/source-read.js";
import { importFile, importRoot, type ImportRoot } from "./attachments.js";
import { inventoryOf, inventoryPath } from "./folder-source.js";
import type { sourceRegistry } from "./import-merge.js";
import { architectureLimits } from "./limits.js";
import { chunks } from "./view.js";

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
  source: ImportRoot,
  document: Source["documents"][number],
  signal: AbortSignal,
): Promise<OriginalState> {
  try {
    const path = document.sourcePath ?? document.path;
    const file = await importFile(source, path);
    if (!("file" in file)) return "unavailable";
    // Imports decode UTF-8 without replacing bytes or dropping the BOM.
    const digest = createHash("sha256");
    await readSourceChunks(
      file.file,
      signal,
      architectureLimits.documentBytes,
      (bytes) => digest.update(bytes),
    );
    return digest.digest("hex") === document.baselineHash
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
    const documents = source.documents.filter(
      (d) => paths.has(d.path) && states.get(d.path) !== "changed",
    );
    if (!documents.length) continue;
    signal.throwIfAborted();
    const folder = location(source, read);
    const base = folder
      ? await importRoot(root, folder, source.id).catch(() => null)
      : null;
    // Overlap a few file reads, but keep the number of open files and
    // buffers independent of the size of the review. Combine in input
    // order so a refusal still names the same first changed document.
    for (const batch of chunks(documents, undefined, 4)) {
      signal.throwIfAborted();
      const results = base
        ? await Promise.all(
            batch.map((document) => originalState(base, document, signal)),
          )
        : undefined;
      signal.throwIfAborted();
      for (const [i, document] of batch.entries()) {
        const state = results?.[i] ?? "unavailable";
        const previous = states.get(document.path);
        if (!previous || previous === "unchanged" || state === "changed")
          states.set(document.path, state);
      }
    }
  }
  return states;
}
