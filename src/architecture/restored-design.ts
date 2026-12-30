// SPDX-License-Identifier: MIT
import {
  designBoundary,
  sharedDesign,
  withLocalDesign,
} from "./design-local.js";
import type { ArchitectureDocument } from "./schema.js";
import { readStoreDocument, type ArchitectureStore } from "./store.js";

/** The documents of a version, by its ID and their paths. */
export interface DocumentsOf {
  id: string;
  paths: readonly string[];
}
/** What the plan's documents are now, and what they would be once it is taken
 * back to `target`: the earlier shared design with today's private sources. A
 * source that was made private since stays private. */
export function restoredDesign(
  store: ArchitectureStore,
  head: DocumentsOf,
  target: DocumentsOf,
): { current: ArchitectureDocument[]; restored: ArchitectureDocument[] } {
  const documentsOf = ({ id, paths }: DocumentsOf) =>
    paths.map((path) => readStoreDocument(store, id, path));
  const current = documentsOf(head),
    texts = new Map(current.map((d) => [d.path, d.text])),
    { local } = designBoundary((p) => texts.get(p), texts.keys());
  return {
    current,
    restored: withLocalDesign(
      sharedDesign(documentsOf(target)).filter((d) => !local.has(d.path)),
      current,
    ),
  };
}
