// SPDX-License-Identifier: MIT
/** Questions between the checkouts of one repository on this machine, until Git
 * brings them. Each checkout writes only its own ignored folder, and reads that
 * of the others: `.pymtheg/shared/talk/<question's key>/question.json` is the
 * question as that checkout knows it, one small file however often it changes;
 * what is said there about another checkout's question lies beside it. */
import { accessSync, constants, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { designFolder } from "../storage/layout.js";
import { otherCheckouts, type OtherCheckout } from "../shared/git-folders.js";
import {
  answerSchema,
  askedSchema,
  type Answer,
  type Asked,
} from "./question.js";
import { answerId } from "./question-together.js";
import {
  inDesign,
  onThisMachine,
  readTalkFile,
  talkFolder,
  talkNames,
  talkFiles,
  writeTalkFile,
  type TalkPlace,
} from "./question-talk-files.js";

const time = z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
const copySchema = z.object({
  /** Its record's ID there. */
  question: z.string().min(1).max(120),
  title: z.string().max(240),
  situation: z.string().max(6000),
  asked: askedSchema,
  answers: z.array(answerSchema.extend({ at: time })).max(1000),
  /** It was asked there: that checkout writes the answers into the plan. */
  isHome: z.boolean(),
  isSetAside: z.boolean(),
  /** What stands there: the plan can say otherwise than the answers. */
  stands: z.object({ title: z.string(), text: z.string() }).optional(),
  holdsUp: z.number().int().min(0),
  /** What is built there on the answer. */
  built: z.array(z.string().max(120)).max(50),
});
export type Copy = Omit<z.infer<typeof copySchema>, "answers" | "asked"> & {
  answers: readonly Answer[];
  asked: Asked;
};
const copyFile = "question.json";

function readCopy(root: string, name: string): Copy | undefined {
  const folder = talkFolder({ root, base: onThisMachine }, name, false);
  return folder === null
    ? undefined
    : copySchema.safeParse(readTalkFile(folder, copyFile)).data;
}
export function ownCopies(root: string): ReadonlyMap<string, Copy> {
  const copies = new Map<string, Copy>();
  for (const name of talkNames({ root, base: onThisMachine })) {
    const copy = readCopy(root, name);
    if (copy) copies.set(name, copy);
  }
  return copies;
}
/** Keeps a copy. A checkout that cannot be written to has none: what it did is
 * in its plan, and Git carries it. */
export function keepCopy(root: string, name: string, copy: Copy) {
  try {
    writeTalkFile({ root, base: onThisMachine }, name, copyFile, copy);
  } catch (error) {
    if (!["EACCES", "EPERM", "EROFS"].includes(codeOf(error))) throw error;
  }
}
const codeOf = (error: unknown) =>
  String((error as NodeJS.ErrnoException).code ?? "");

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

/** What the other checkouts say of a question. */
export interface CopyThere {
  from: OtherCheckout;
  copy: Copy;
}
export interface Copies {
  of: (name: string) => readonly CopyThere[];
  all: ReadonlyMap<string, readonly CopyThere[]>;
  /** Checkouts that are there and cannot be read. */
  unread: readonly string[];
}
export function copiesElsewhere(root: string): Copies {
  const { others, unread } = otherCheckouts(root);
  const all = new Map<string, CopyThere[]>();
  for (const from of others)
    try {
      for (const [name, copy] of ownCopies(from.root)) {
        const there = all.get(name);
        if (there) there.push({ from, copy });
        else all.set(name, [{ from, copy }]);
      }
    } catch {
      unread.push(from.root);
    }
  return { of: (name) => all.get(name) ?? [], all, unread };
}

/** Where a question's talk is: here, and in the checkouts that know of it. */
export const talkPlaces = (
  root: string,
  there: readonly CopyThere[],
): TalkPlace[] =>
  [root, ...there.map(({ from }) => from.root)].flatMap((one) => [
    { root: one, base: inDesign },
    { root: one, base: onThisMachine },
  ]);

/** How long a settled question is kept for the other checkouts. */
const keptForMs = 14 * 24 * 60 * 60 * 1000;
/** Removes what has arrived: an answer or message that the checkout which
 * asked has taken; and of the questions asked here, those the plan has no more
 * (`isThere`), and those settled long ago, which Git has brought by then. */
export function tidyCopies(
  root: string,
  elsewhere: Copies,
  isThere: (name: string, question: string) => boolean,
  now = Date.now(),
) {
  for (const [name, copy] of ownCopies(root)) {
    const here = { root, base: onThisMachine };
    const home = elsewhere.of(name).find((one) => one.copy.isHome);
    const isTaken = () => {
      if (!home) return false;
      const taken = new Set(home.copy.answers.map(answerId));
      const said = new Set(
        talkFiles([{ root: home.from.root, base: inDesign }], name).keys(),
      );
      return (
        copy.answers.every((turn) => taken.has(answerId(turn))) &&
        [...talkFiles([here], name).keys()].every((file) => said.has(file))
      );
    };
    const last = copy.answers.at(-1)?.at ?? copy.asked.at ?? "";
    const isOld =
      (copy.isSetAside || copy.stands !== undefined) &&
      now - Date.parse(last) > keptForMs;
    if (copy.isHome ? isOld || !isThere(name, copy.question) : isTaken())
      rmSync(talkFolder(here, name, false)!, { recursive: true, force: true });
  }
}
