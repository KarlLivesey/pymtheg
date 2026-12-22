// SPDX-License-Identifier: MIT
// The next design of a Studio, MCP or CLI save, prepared and indexed, and
// refused before its transaction when a record could not be written to the
// committed design folder.
import { planRecordNameProblem } from "../architecture/design-text.js";
import type { ArchitectureDocument } from "../architecture/schema.js";
import { prepareAndIndexInWorker } from "../architecture/runner.js";
import {
  linkedHeadings,
  prepareSave,
  prepareStoreHeadings,
} from "../architecture/prepared-save.js";
import {
  checkStoredDocuments,
  nativeDocumentsOf,
  type ArchitectureStore,
} from "../architecture/store.js";
import { headingRegistryPath } from "../architecture/headings.js";
import { dropUnsettled } from "../architecture/index-cache.js";
import { StudioError } from "./errors.js";

/** The documents at `paths`, in their order, with `edited` in place of the
 * one at its path, or added last when it is new: a save keeps the order the
 * documents, and so the records they hold, are listed in. */
export function documentsWith(
  paths: readonly string[],
  read: (path: string) => ArchitectureDocument,
  edited: ArchitectureDocument,
): ArchitectureDocument[] {
  const documents = paths.map((path) =>
    path === edited.path ? edited : read(path),
  );
  if (!paths.includes(edited.path)) documents.push(edited);
  return documents;
}

export async function prepareDesign(
  current: ArchitectureDocument[],
  next: ArchitectureDocument[],
  signal: AbortSignal,
  measureCapacity = false,
) {
  const prepared = await prepareAndIndexInWorker(
    current,
    next,
    signal,
    measureCapacity,
  );
  const problem = planRecordNameProblem(
    prepared.index.entities,
    prepared.documents,
  );
  if (problem) throw new StudioError(400, problem);
  return prepared;
}

/** `prepareDesign` for a save over the revision `head` of `store`, checked
 * and recorded from views of both (prepared-save.ts): no whole index of
 * either is made. */
export function prepareDesignSave(
  store: ArchitectureStore,
  head: string | null,
  current: ArchitectureDocument[],
  next: ArchitectureDocument[],
  signal: AbortSignal,
) {
  // Only the documents other than the native plan's are prepared: the
  // heading prepare changes none of them but the heading registry, and
  // reads plans only for the headings they link to (`linkedHeadings`).
  const plans = new Set([
    ...nativeDocumentsOf(current),
    ...nativeDocumentsOf(next),
  ]);
  const others = (documents: ArchitectureDocument[]) =>
    documents.filter((d) => !plans.has(d.path));
  const linked = linkedHeadings(store, head, current, next);
  // Headings are read from checked texts. The head's are all checked now, in
  // one pass, so that those the save leaves as they were are not read again
  // for each step: the results kept for their hashes are used.
  const textsChecked =
    head !== null &&
    [...current, ...next].some((d) => /\.(md|rst)$/i.test(d.path));
  if (textsChecked) checkStoredDocuments(store, head);
  if (signal.aborted) throw Error("Architecture import cancelled");
  try {
    const prepared = prepareStoreHeadings(
      store,
      others(current),
      others(next),
      new Set(linked),
      textsChecked,
    );
    const registry = prepared.find((d) => d.path === headingRegistryPath);
    const documents = [
      ...next.filter((d) => d.path !== headingRegistryPath),
      ...(registry ? [registry] : []),
    ];
    const save = prepareSave(store, head, documents, textsChecked);
    if (save.nameProblem) throw new StudioError(400, save.nameProblem);
    return { documents, save };
  } finally {
    // A save refused before its index was built keeps nothing of its draft.
    dropUnsettled(store.residentCache);
  }
}
