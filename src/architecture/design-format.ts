// SPDX-License-Identifier: MIT
/** Which format a design folder is written in, so that a release that cannot
 * read it says so instead of finding faults in it. `format.json` at the top of
 * the folder has it: `{ "format": 2, "writtenBy": "0.12.0" }`. A folder without
 * the file is of format 1, the only one this release writes: it never makes
 * one.
 *
 * A release that writes what an earlier one cannot read (a field of a version,
 * a second open version, another layout) raises the number, and does so only in
 * a plan that has it. */
import { z } from "zod";
import { designFolder } from "../storage/layout.js";
import { identity } from "../shared/identity.js";
import { ArchitectureConflict } from "./import-merge.js";
import { jsonProblem } from "../shared/json-problem.js";

export const formatFile = "format.json";
const readable = 1;
const formatSchema = z.looseObject({
  format: z.number().int().min(1),
  /** The release that wrote it. */
  writtenBy: z
    .string()
    .regex(/^[\w.+-]{1,40}$/)
    .optional()
    .catch(undefined),
});

/** The design files are of a later release: nothing in them is at fault. */
export class LaterDesign extends ArchitectureConflict {
  readonly code = "needs-later-release";
  readonly retryable = false;
  /** What an agent is told to do about it. */
  readonly action =
    "Tell your user that this plan needs a later Pymtheg. Leave the design files as they are: nothing in them is wrong. No complete answer is claimed.";
}

/** Refuses a folder of a later format, by the text of its `formatFile`; a file
 * that does not say one is at fault, and named. */
export function refuseLaterFormat(text: string): void {
  const invalid = (problem: string, cause?: unknown) =>
    new ArchitectureConflict(
      `${designFolder}/${formatFile} is not valid${problem}. Nothing was changed.`,
      { cause },
    );
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw invalid(` JSON${jsonProblem(text, error)}`, error);
  }
  const { success, data, error } = formatSchema.safeParse(json);
  if (!success)
    throw invalid(': "format" has to be a whole number from 1 on', error);
  const { format, writtenBy } = data;
  if (format > readable)
    throw new LaterDesign(
      `This plan needs a later Pymtheg${writtenBy ? ` (it was written by ${writtenBy})` : ""}. Upgrade with ${identity.cli} upgrade; nothing was changed.`,
    );
}
