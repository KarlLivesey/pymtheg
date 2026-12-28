// SPDX-License-Identifier: MIT
/** Saying something of a question only here, and sharing it: a person makes
 * an answer or a remark of it, in words they have seen. What is shared is as
 * any other: nothing of it says that there was a draft. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { PlanVersionError } from "./plan-versions.js";
import type { NewPhoto } from "./photo-files.js";
import { withPhotosUnder, type PhotosUnder } from "./photos-under.js";
import { bare } from "./plan-records-read.js";
import type { RecordWriteInput } from "./plan-versions-store.js";
import { sameWho, wordsSchema, type Who } from "./question.js";
import {
  addDraft,
  draftsIn,
  named,
  putBack,
  removeDrafts,
  takeOut,
  type KeptDraft,
} from "./question-drafts.js";
import {
  answerQuestion,
  writeToQuestion,
  type AnsweredQuestion,
  type WrittenMessage,
} from "./questions-change.js";
import {
  draftRoots,
  findQuestion,
  reading,
  type Question,
} from "./questions-read.js";

type AboutOne = CodeLinkOptions & { question: string; by: Who };
const withDrafts = <T>(
  input: AboutOne,
  use: (question: Question, drafts: KeptDraft[], root: string) => T,
) =>
  reading(input, (now) => {
    const question = findQuestion(now, bare(input.question));
    const { name } = question.talk;
    return use(question, draftsIn(draftRoots(now, name), name), now.root);
  });

/** Writes something that stays on this machine. */
export function draftOf(
  input: AboutOne & { words: string; now?: Date },
): Promise<{ question: string; draft: string; already: boolean }> {
  const { by } = input,
    words = input.words.trim();
  if (!words || words.length > 4000)
    throw new PlanVersionError(
      "invalid-input",
      words
        ? "A draft has at most 4,000 characters. Write several."
        : "Say something: words.",
    );
  return withDrafts(input, ({ record, talk }, drafts, root) => {
    const last = drafts.at(-1),
      before = drafts.findLast((one) => !one.wasBeingShared);
    if (before && before.words === words && sameWho(before.by, by))
      return { question: record.id, draft: before.id, already: true };
    const draft = addDraft(root, talk.name, { by, words }, last, input.now);
    return { question: record.id, draft, already: false };
  });
}

export interface DraftsGone {
  question: string;
  removed: string[];
  /** Named, and in a folder that cannot be written now. */
  stillThere: string[];
  /** How many are left under the question. */
  left: number;
}
function remove(
  { record, talk }: Question,
  drafts: readonly KeptDraft[],
  gone: readonly KeptDraft[],
): DraftsGone {
  const kept = removeDrafts(gone, talk.name);
  return {
    question: record.id,
    removed: gone.filter((one) => !kept.includes(one)).map(({ id }) => id),
    stillThere: kept.map(({ id }) => id),
    left: drafts.length - gone.length + kept.length,
  };
}
/** Throws drafts away. An agent only its own. */
export const discardDrafts = (
  input: AboutOne & { drafts: readonly string[] },
): Promise<DraftsGone> =>
  withDrafts(input, (question, drafts) => {
    const { by } = input,
      gone = named(drafts, input.drafts, question.record.id);
    const other = gone.find((one) => !sameWho(one.by, by));
    if (by.is === "agent" && other)
      throw new PlanVersionError(
        "invalid-input",
        `${other.id} is a draft of ${other.by.name}. An agent throws away only its own; nothing was changed.`,
      );
    return remove(question, drafts, gone);
  });

export type Shared = DraftsGone & {
  answer?: AnsweredQuestion & PhotosUnder;
  remark?: WrittenMessage;
};
/** Shares `words` as the answer, with a choice perhaps, as a remark or to ask
 * back, and removes the drafts that
 * are named: only those. Always with the words themselves, so that nobody
 * shares what they have not seen. The drafts are taken away first, and put back
 * where nothing was said. */
export async function shareDraft(
  input: RecordWriteInput &
    AboutOne & {
      words: string;
      as: "answer" | "remark" | "asks-back";
      /** With an answer: the choice it goes along with. */
      choice?: string | undefined;
      drafts?: readonly string[];
      /** How many answers there were when the words were looked at; another
       * since is not written over. */
      seen?: number;
      evenIfBuilt?: boolean;
      photos?: readonly NewPhoto[];
      now?: Date;
    },
): Promise<Shared> {
  const { by, as, choice, drafts: ids = [], photos = [], ...rest } = input;
  if (by.is !== "person" || by.passedOnBy !== undefined)
    throw new PlanVersionError(
      "invalid-input",
      "Only a person shares a draft, in words they have seen. Nothing was shared.",
    );
  const { data: words } = wordsSchema.safeParse(input.words);
  if (words === undefined)
    throw new PlanVersionError(
      "invalid-input",
      "What is shared has 1 to 4,000 characters. Say it shorter; nothing was shared.",
    );
  const { taken, talk, seen } = await withDrafts(input, (question, drafts) => {
    const used = named(drafts, ids, question.record.id);
    const stopped = used.find((one) => one.wasBeingShared);
    if (stopped)
      throw new PlanVersionError(
        "invalid-input",
        `${stopped.id} was being shared when that stopped. Look whether it was said; then discard it, or draft it again. Nothing was shared.`,
      );
    return {
      seen: input.seen ?? question.answers.length,
      talk: question.talk.name,
      taken: takeOut(used, question.talk.name),
    };
  });
  let said: Pick<Shared, "answer" | "remark">;
  try {
    said =
      as === "answer"
        ? {
            answer: await withPhotosUnder({ ...rest, by, photos }, () =>
              answerQuestion({
                ...rest,
                by,
                seen,
                reply: { words, ...(choice === undefined ? {} : { choice }) },
              }),
            ),
          }
        : {
            remark: await writeToQuestion({
              ...rest,
              by,
              words,
              photos,
              ...(as === "asks-back" ? { does: as } : {}),
            }),
          };
  } catch (error) {
    putBack(taken, talk);
    throw error;
  }
  return withDrafts(input, (question, drafts) => ({
    ...remove(question, drafts, taken),
    ...said,
  }));
}
