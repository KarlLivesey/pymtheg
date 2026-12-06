// SPDX-License-Identifier: MIT
// The next design of a Studio, MCP or CLI save, prepared and indexed, and
// refused before its transaction when a record could not be written to the
// committed design folder.
import { planRecordNameProblem } from "../architecture/design-text.js";
import type { ArchitectureDocument } from "../architecture/schema.js";
import { prepareAndIndexInWorker } from "../architecture/runner.js";
import { StudioError } from "./errors.js";

export async function prepareDesign(
  current: ArchitectureDocument[],
  next: ArchitectureDocument[],
  signal: AbortSignal,
) {
  const prepared = await prepareAndIndexInWorker(current, next, signal);
  const problem = planRecordNameProblem(prepared.index.entities);
  if (problem) throw new StudioError(400, problem);
  return prepared;
}
