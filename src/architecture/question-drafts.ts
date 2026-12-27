// SPDX-License-Identifier: MIT
/** What is said of a question only here: a person thinks aloud, with an agent
 * perhaps, before saying it for all to read. One small file each beside the
 * question's talk on this machine, ignored by Git. All worktrees here read it.
 *
 * A draft leaves only as words that a person shares (questions-drafts.ts).
 * Nothing else reads these files, and nothing that is shared refers to them:
 * whose turn it is, the answers and the talk are what they are without. */
import { randomBytes } from "node:crypto";
import { readdirSync, renameSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isFileError } from "../shared/file-errors.js";
import { PlanVersionError } from "./plan-versions.js";
import { whoSchema, wordsSchema, type Who } from "./question.js";
import { here } from "./question-copies.js";
import {
  readTalkFile,
  stamp,
  talkFolder,
  writeTalkFile,
} from "./question-talk-files.js";

const draftSchema = z.object({
  by: whoSchema,
  at: z.iso.datetime(),
  words: wordsSchema,
});
export type Draft = z.infer<typeof draftSchema> & {
  id: string;
  /** Said with each, for whoever reads one alone. */
  onlyHere: true;
  /** It was being shared when that stopped: whether it was said has to be
   * looked at. */
  wasBeingShared?: true;
};
/** Where one is: only what removes it needs that. */
export type KeptDraft = Draft & { root: string; file: string };

const draftFile = /^\d{8}T\d{9}Z-([0-9a-f]{12})\.(draft|sharing)\.json$/;
export const isDraft = (file: string) => draftFile.test(file);

/** The drafts under a question in these checkouts, the oldest first. */
export function draftsIn(roots: readonly string[], name: string): KeptDraft[] {
  const drafts: KeptDraft[] = [];
  for (const root of new Set(roots)) {
    const folder = talkFolder(here(root), name, false);
    for (const file of folder === null ? [] : readdirSync(folder)) {
      const [, id, state] = draftFile.exec(file) ?? [];
      if (id === undefined) continue;
      const { data } = draftSchema.safeParse(readTalkFile(folder!, file));
      if (data)
        drafts.push({
          id: id.slice(0, 6),
          ...data,
          onlyHere: true,
          ...(state === "sharing" ? { wasBeingShared: true } : {}),
          root,
          file,
        });
    }
  }
  return drafts.sort((a, b) => (a.file < b.file ? -1 : 1));
}
export function addDraft(
  root: string,
  name: string,
  { by, words }: { by: Who; words: string },
  last: Draft | undefined,
  now = new Date(),
): string {
  const after = last ? Date.parse(last.at) + 1 : 0,
    at = new Date(Math.max(now.getTime(), after)).toISOString();
  const id = randomBytes(6).toString("hex");
  const draft = { by, at, words };
  writeTalkFile(here(root), name, `${stamp(at)}-${id}.draft.json`, draft);
  return id.slice(0, 6);
}
/** Those that are named; refused where one is not there, or a name fits two. */
export function named(
  drafts: readonly KeptDraft[],
  ids: readonly string[],
  question: string,
): KeptDraft[] {
  const refuse = (why: string) =>
    new PlanVersionError("item-not-found", why, [question]);
  const found = new Set<KeptDraft>();
  for (const id of ids) {
    const like = drafts.filter((one) => one.id === id);
    if (!like.length)
      throw refuse(
        `There is no draft ${id} under ${question} on this machine.`,
      );
    if (like.length > 1)
      throw refuse(
        `${id} names ${like.length} drafts: ${like.map(({ by, at }) => `${by.name}, ${at}`).join("; ")}. Nothing was changed. Write the one you mean again; it gets another name.`,
      );
    found.add(like[0]!);
  }
  return drafts.filter((one) => found.has(one));
}
/** Takes drafts out of their place before their words are said, all or none:
 * so nobody else shares them, and a stop shows (`wasBeingShared`). */
export function takeOut(
  drafts: readonly KeptDraft[],
  name: string,
): KeptDraft[] {
  const out: KeptDraft[] = [];
  for (const one of drafts)
    try {
      const file = one.file.replace(/\.draft\.json$/, ".sharing.json");
      move(one, name, file);
      out.push({ ...one, file });
    } catch (error) {
      putBack(out, name);
      if (!isFileError(error)) throw error;
      throw new PlanVersionError(
        "invalid-input",
        `${one.id} cannot be taken out of ${one.root} (${error.code}), so it would be left there. Nothing was shared.`,
      );
    }
  return out;
}
export function putBack(taken: readonly KeptDraft[], name: string) {
  for (const one of taken)
    move(one, name, one.file.replace(/\.sharing\.json$/, ".draft.json"));
}
function move({ root, file }: KeptDraft, name: string, to: string) {
  const folder = talkFolder(here(root), name, false)!;
  renameSync(join(folder, file), join(folder, to));
}
/** Removes them, in whichever worktree they are: a draft is written once, so
 * nothing of it can be lost but itself. Returns those that are still there. */
export function removeDrafts(
  drafts: readonly KeptDraft[],
  name: string,
): KeptDraft[] {
  return drafts.filter(({ root, file }) => {
    try {
      const folder = talkFolder(here(root), name, false);
      if (folder === null) return false;
      rmSync(join(folder, file), { force: true });
      if (!readdirSync(folder).length) rmdirSync(folder);
      return false;
    } catch (error) {
      if (!isFileError(error)) throw error;
      return true;
    }
  });
}
