// SPDX-License-Identifier: MIT
/** Questions between the checkouts of one repository on this machine, until Git
 * brings them. Each checkout writes only its own ignored folder,
 * `.pymtheg/shared/talk/<question's key>/`, and reads those of the others.
 *
 * `question.json` is the question as the plan of its owner has it, the checkout
 * that asked: nobody else writes one, and an answer in it is saved. An answer
 * given in another checkout is a file of its own there, written once; so is
 * what is said (question-talk-files.ts). The owner takes both, and then they
 * are removed. */
import { randomBytes } from "node:crypto";
import { accessSync, constants, readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { designFolder } from "../storage/layout.js";
import { otherCheckouts, type OtherCheckout } from "../shared/git-folders.js";
import { answerSchema, askedSchema, type Answer } from "./question.js";
import { idOf, type Loose } from "./question-together.js";
import { dropTakenPhotos, isPhoto } from "./photo-files.js";
import {
  inDesign,
  isMessage,
  onThisMachine,
  readTalkFile,
  stamp,
  talkFolder,
  talkNames,
  talkFiles,
  writeTalkFile,
  type TalkPlace,
} from "./question-talk-files.js";

const time = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
const id = z.string().min(1).max(300);
const copySchema = z.object({
  /** Its record's ID there. */
  question: z.string().min(1).max(120),
  title: z.string().max(240),
  situation: z.string().max(6000),
  asked: askedSchema,
  answers: z.array(answerSchema.extend({ at: time })).max(1000),
  isSetAside: z.boolean(),
  /** What stands there: the plan can say otherwise than the answers. */
  stands: z.object({ title: z.string(), text: z.string() }).optional(),
  /** The decisions its answers made there, and which of them count. */
  decisions: z
    .array(z.object({ id: z.string().max(200), counts: z.boolean() }))
    .optional(),
  /** Its decision was edited there after the answers. */
  isEdited: z.boolean(),
  holdsUp: z.number().int().min(0),
  /** What is built there on the answer. */
  built: z.array(z.string().max(120)).max(50),
});
export type Copy = Omit<z.infer<typeof copySchema>, "answers"> & {
  answers: readonly Answer[];
};
const looseSchema = z.object({
  ...answerSchema.omit({
    agrees: true,
    takesBack: true,
    choice: true,
    id: true,
  }).shape,
  at: time,
  agreesTo: id.optional(),
  takesOneBack: id.optional(),
  chooses: z.object({ of: id, place: z.number().int().min(0) }).optional(),
  over: z.string().max(100).optional(),
});
const copyFile = "question.json",
  looseFile = /^(\d{8}T\d{9}Z-[0-9a-f]{12})\.answer\.json$/;
export const here = (root: string): TalkPlace => ({
  root,
  base: onThisMachine,
});
/** The ID of an answer given now: no two have the same. */
export const newAnswerId = (at: string) =>
  `${stamp(at)}-${randomBytes(6).toString("hex")}`;

const codeOf = (error: unknown) =>
  String((error as NodeJS.ErrnoException).code ?? "");
export const isClosed = (error: unknown) =>
  ["EACCES", "EPERM", "EROFS"].includes(codeOf(error));

export function readCopy(root: string, name: string): Copy | undefined {
  const folder = talkFolder(here(root), name, false);
  return folder === null
    ? undefined
    : copySchema.safeParse(readTalkFile(folder, copyFile)).data;
}
/** Publishes a question asked here, where that says something else than what is
 * there. A checkout that cannot be written to has it in its plan all the same,
 * and Git carries it. */
export function keepCopy(root: string, name: string, copy: Copy) {
  const folder = talkFolder(here(root), name, false),
    before = folder === null ? undefined : readTalkFile(folder, copyFile);
  if (isDeepStrictEqual(before, JSON.parse(JSON.stringify(copy)))) return;
  try {
    writeTalkFile(here(root), name, copyFile, copy);
  } catch (error) {
    if (!isClosed(error)) throw error;
  }
}
/** Gives an answer to a question of another checkout. */
export function giveAnswer(
  root: string,
  name: string,
  { id, ...answer }: Loose,
) {
  try {
    writeTalkFile(here(root), name, `${id}.answer.json`, answer);
  } catch (error) {
    if (!isClosed(error)) throw error;
    throw Object.assign(
      Error(
        `This answer could not be kept, and nothing was saved: ${onThisMachine} cannot be written in this worktree. Answer in the worktree that asked, or where it can.`,
        { cause: error },
      ),
      { code: codeOf(error) },
    );
  }
}
/** What a checkout has of a question. Its folder is looked at once. */
function readBoth(root: string, name: string) {
  const folder = talkFolder(here(root), name, false),
    loose: Loose[] = [];
  let copy: Copy | undefined,
    hasTalk = false,
    drafts = 0;
  const photos: string[] = [];
  for (const file of folder === null ? [] : readdirSync(folder)) {
    const id = looseFile.exec(file)?.[1];
    if (id) {
      const { data } = looseSchema.safeParse(readTalkFile(folder!, file));
      if (data) loose.push({ ...data, id });
    } else if (file === copyFile)
      copy = copySchema.safeParse(readTalkFile(folder!, file)).data;
    else if (isMessage(file)) hasTalk = true;
    else if (/\.(draft|sharing)\.json$/.test(file)) drafts++;
    else if (isPhoto(file)) photos.push(file);
  }
  return { copy, loose, hasTalk, drafts, photos };
}

/** Whether a checkout can take answers: into its plan and the design folder
 * alike. With one of them alone, looking at the questions would leave a change
 * half saved. */
export const canTake = (root: string) =>
  [onThisMachine, designFolder, `${designFolder}/plan/records`].every(
    (path) => {
      try {
        accessSync(join(root, path), constants.W_OK);
        return true;
      } catch (error) {
        return codeOf(error) === "ENOENT";
      }
    },
  );

/** The other checkout that asked a question, and what it says of it. */
export interface Owner {
  from: OtherCheckout;
  copy: Copy;
}
/** What the checkouts of this repository have of one question. */
export interface Between {
  owner?: Owner;
  /** It was asked here. */
  isOwn: boolean;
  /** Answers given in checkouts that did not ask, this one too. */
  loose: Loose[];
  /** Where there is something of it. */
  roots: string[];
  /** Those of them with messages that are not in a design yet. */
  withTalk: string[];
  /** How many drafts of it are in which of them (question-drafts.ts). */
  drafts: { root: string; count: number }[];
  /** And photos outside of a design, by their files. */
  photos: { root: string; file: string }[];
}
export interface Checkouts {
  of: (name: string) => Between;
  all: ReadonlyMap<string, Between>;
  /** Checkouts that are there and cannot be read. */
  unread: readonly string[];
}
export const nothing = (): Between => ({
  isOwn: false,
  loose: [],
  roots: [],
  withTalk: [],
  drafts: [],
  photos: [],
});
/** Of all questions, or of those alone that this checkout has something of. */
export function betweenCheckouts(
  root: string,
  which: "all" | "mine" = "all",
  /** Those looked at, where they are known already. */
  among?: readonly OtherCheckout[],
): Checkouts {
  const mine = new Set(which === "mine" ? talkNames(here(root)) : []);
  if (which === "mine" && !mine.size)
    return { of: nothing, all: new Map(), unread: [] };
  const looked = among ? undefined : otherCheckouts(root),
    others = among ?? looked!.others,
    unread = looked?.unread ?? [];
  const all = new Map<string, Between>();
  for (const from of [undefined, ...others])
    try {
      const at = from?.root ?? root;
      for (const name of talkNames(here(at))) {
        if (which === "mine" && !mine.has(name)) continue;
        const one = all.get(name) ?? nothing();
        const { copy, loose, hasTalk, drafts, photos } = readBoth(at, name);
        if (copy && from) one.owner ??= { from, copy };
        else if (copy) one.isOwn = true;
        one.loose.push(...loose);
        one.roots.push(at);
        if (hasTalk) one.withTalk.push(at);
        if (drafts) one.drafts.push({ root: at, count: drafts });
        one.photos.push(...photos.map((file) => ({ root: at, file })));
        all.set(name, one);
      }
    } catch (error) {
      if (!from) throw error;
      unread.push(from.root);
    }
  return { of: (name) => all.get(name) ?? nothing(), all, unread };
}

/** Where a question has talk: here, or in the checkouts that know of it. */
export const talkPlaces = (
  root: string,
  name: string,
  { roots, withTalk }: Between,
  isInDesign: (root: string, name: string) => boolean,
): TalkPlace[] => [
  ...[...new Set([root, ...roots])]
    .filter((one) => isInDesign(one, name))
    .map((one) => ({ root: one, base: inDesign })),
  ...withTalk.map(here),
];

/** Removes what was said here of a question, once `taken` has it: the answers
 * with their IDs, and the messages in that checkout's design. */
export function removeTaken(
  root: string,
  name: string,
  taken: { root: string; answers: readonly Answer[] },
) {
  dropTakenPhotos(root, name, taken.root);
  const folder = talkFolder(here(root), name, false);
  if (folder === null) return;
  const ids = new Set(taken.answers.map(idOf)),
    said = talkFiles([{ root: taken.root, base: inDesign }], name);
  try {
    for (const file of readdirSync(folder))
      if (ids.has(looseFile.exec(file)?.[1] ?? "") || said.has(file))
        rmSync(join(folder, file));
    rmdirSync(folder);
  } catch (error) {
    // Something is left in it; or nothing here can be changed.
    if (!isClosed(error) && codeOf(error) !== "ENOTEMPTY") throw error;
  }
}
export const days = 24 * 60 * 60 * 1000;
/** How long a settled question is kept for the other checkouts: Git has
 * brought it by then. */
const settledKeptForMs = 14 * days;
/** How long one is that the plan here does not have: it can be on another
 * branch, and is there again when the checkout is back on it. */
const missingKeptForMs = 60 * days;
/** Removes questions asked here that were settled long ago, or that the plan
 * has no more (`isThere`) and nobody answered for long. */
export function removeOld(
  root: string,
  isThere: (name: string, question: string) => boolean,
) {
  for (const name of talkNames(here(root))) {
    const copy = readCopy(root, name);
    if (!copy) continue;
    const last = copy.answers.at(-1)?.at ?? copy.asked.at ?? "",
      age = Date.now() - Date.parse(last);
    if (
      ((copy.isSetAside || copy.stands !== undefined) &&
        age > settledKeptForMs) ||
      (age > missingKeptForMs && !isThere(name, copy.question))
    )
      rmSync(join(talkFolder(here(root), name, false)!, copyFile), {
        force: true,
      });
  }
}
