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
) {
  const prepared = await prepareAndIndexInWorker(current, next, signal);
  const problem = planRecordNameProblem(
    prepared.index.entities,
    prepared.documents,
  );
  if (problem) throw new StudioError(400, problem);
  return prepared;
}

/** `prepareDesign` for a save checked and recorded where it is indexed
 * (prepared-save.ts): its index stays in the architecture worker. */
export async function prepareDesignSave(
  current: ArchitectureDocument[],
  next: ArchitectureDocument[],
  signal: AbortSignal,
) {
  const prepared = await prepareSaveInWorker(current, next, signal);
  if (prepared.save.nameProblem)
    throw new StudioError(400, prepared.save.nameProblem);
  return prepared;
}
