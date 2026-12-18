// SPDX-License-Identifier: MIT
// The next design of a Studio, MCP or CLI save, prepared and indexed, and
// refused before its transaction when a record could not be written to the
// committed design folder.
import { planRecordNameProblem } from "../architecture/design-text.js";
import type { ArchitectureDocument } from "../architecture/schema.js";
import {
  prepareAndIndexInWorker,
  prepareSaveInWorker,
} from "../architecture/runner.js";
import { linkedHeadings, prepareSave } from "../architecture/prepared-save.js";
import {
  nativeDocumentsOf,
  type ArchitectureStore,
} from "../architecture/store.js";
import { headingRegistryPath } from "../architecture/headings.js";
import { prepareHeadingIdentities } from "../architecture/heading-identities.js";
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
export async function prepareDesignSave(
  store: ArchitectureStore,
  head: string | null,
  current: ArchitectureDocument[],
  next: ArchitectureDocument[],
  signal: AbortSignal,
) {
  // Only the documents other than the native plan's are prepared: the
  // heading prepare changes none of them but the heading registry, and
  // reads plans only for the headings they link to (`linkedHeadings`).
  // Without Markdown to read, it is prepared here; it may still keep the
  // registry (identities reserved for headings whose document is gone).
  const plans = new Set([
    ...nativeDocumentsOf(current),
    ...nativeDocumentsOf(next),
  ]);
  // Read whole for the heading prepare (as plain documents: a stored one
  // carries its hash and size besides).
  const others = (documents: ArchitectureDocument[]) =>
    documents
      .filter((d) => !plans.has(d.path))
      .map(({ path, text }) => ({ path, text }));
  const linked = linkedHeadings(store, head, current, next);
  const prepared = others(next).some((d) => /\.(md|rst)$/i.test(d.path))
    ? (await prepareSaveInWorker(others(current), others(next), signal, linked))
        .documents
    : prepareHeadingIdentities(
        others(current),
        others(next),
        undefined,
        new Set(linked),
      );
  const registry = prepared.find((d) => d.path === headingRegistryPath);
  const documents = [
    ...next.filter((d) => d.path !== headingRegistryPath),
    ...(registry ? [registry] : []),
  ];
  const save = prepareSave(store, head, documents);
  if (save.nameProblem) throw new StudioError(400, save.nameProblem);
  return { documents, save };
}
