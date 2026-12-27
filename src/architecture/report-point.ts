// SPDX-License-Identifier: MIT
/** From when a report looks back: since whoever reads it last read one. That is
 * kept on this machine in a small file for each person, beside what else Git
 * ignores, and for each checkout on its own: better told twice than never.
 *
 * It moves on only when something has happened since. Else whoever opens a
 * report again would read that nothing has, and have lost what was there. */
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { isFileError } from "../shared/file-errors.js";
import { hash } from "../shared/identity.js";
import { keepOutOfGit } from "../storage/local.js";
import { ArchitectureConflict } from "./import-merge.js";
import { readTalkFile, talkFolder } from "./question-talk-files.js";

const time = z.iso.datetime();
const pointSchema = z.object({
  /** What was shown last looked back to here. */
  from: time,
  /** Whether that was a reading too, and not the first look. */
  wasRead: z.boolean(),
  /** When it was shown. */
  read: time,
  /** How much of each kind was known then, of all since this day. More of it
   * from before that reading came later, by Git say. */
  base: time,
  known: z.record(z.string(), z.number()),
  /** What had come so when it was shown, and since when it was looked for. */
  late: z.object({ count: z.number().int(), from: time }).optional(),
});
export type ReadingPoint = z.infer<typeof pointSchema>;

/** Where reports and the places of their readers are kept. */
export const reports = ".pymtheg/shared/reports";
const fileOf = (person: string) =>
  `${hash(person.trim().toLowerCase()).slice(0, 12)}.read.json`;

export function readingPoint(
  root: string,
  person: string,
): ReadingPoint | undefined {
  try {
    const folder = talkFolder({ root, base: reports }, undefined, false);
    return folder === null
      ? undefined
      : pointSchema.safeParse(readTalkFile(folder, fileOf(person))).data;
  } catch (error) {
    if (isNoPlace(error)) return undefined;
    throw error;
  }
}
/** Where it cannot be written, or nothing is set up, the next report tells the
 * same again. */
export function keepReadingPoint(
  root: string,
  person: string,
  point: ReadingPoint,
): void {
  if (!existsSync(join(root, ".pymtheg"))) return;
  let staged: string | undefined;
  try {
    const folder = talkFolder({ root, base: reports }, undefined, true)!;
    keepOutOfGit(folder);
    staged = join(folder, `.${randomUUID()}.tmp`);
    writeFileSync(staged, JSON.stringify(point) + "\n", { flag: "wx" });
    renameSync(staged, join(folder, fileOf(person)));
  } catch (error) {
    if (!isNoPlace(error)) throw error;
    if (staged) rmSync(staged, { force: true });
  }
}
/** It cannot be read or written, or a link leads elsewhere on the way. */
export const isNoPlace = (error: unknown) =>
  isFileError(error) || error instanceof ArchitectureConflict;
