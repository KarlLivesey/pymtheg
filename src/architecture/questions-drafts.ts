// SPDX-License-Identifier: MIT
/** Saying something of a question only here, and sharing it: a person makes
 * an answer or a remark of it, in words they have seen. What is shared is as
 * any other: nothing of it says that there was a draft. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { PlanVersionError } from "./plan-versions.js";
import { bare } from "./plan-records-read.js";
import type { RecordWriteInput } from "./plan-versions-store.js";
import { sameWho, type Who } from "./question.js";
import {
  addDraft,
  draftsIn,
  named,
  removeDrafts,
  type KeptDraft,
} from "./question-drafts.js";
import { talkSince } from "./question-talk-files.js";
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
    const last = drafts.at(-1);
    if (last && last.words === words && sameWho(last.by, by))
      return { question: record.id, draft: last.id, already: true };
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
  /** It was shared before, and stopped before its drafts were removed. */
  already: boolean;
  answer?: AnsweredQuestion;
  remark?: WrittenMessage;
};
/** Shares `words` as the answer, or as a remark, and then removes the drafts
 * that are named: only those. Always with the words themselves, so that nobody
 * shares what they have not seen. Called again after a stop in between, it only
 * removes the drafts. */
export async function shareDraft(
  input: RecordWriteInput &
    AboutOne & {
      words: string;
      as: "answer" | "remark";
      drafts?: readonly string[];
      evenIfBuilt?: boolean;
      now?: Date;
    },
): Promise<Shared> {
  const { by, as, drafts: ids = [], ...rest } = input,
    words = input.words.trim();
  if (by.is !== "person" || by.passedOnBy !== undefined)
    throw new PlanVersionError(
      "invalid-input",
      "Only a person shares a draft, in words they have seen. Nothing was shared.",
    );
  const isShared = await withDrafts(input, (question, drafts) => {
    const used = named(drafts, ids, question.record.id).at(-1);
    return !!used && wasSaid(question, by, words, as, used.at);
  });
  const said = isShared
    ? {}
    : as === "answer"
      ? { answer: await answerQuestion({ ...rest, by, reply: { words } }) }
      : { remark: await writeToQuestion({ ...rest, by, words }) };
  return withDrafts(input, (question, drafts) => ({
    ...remove(question, drafts, named(drafts, ids, question.record.id)),
    already: isShared,
    ...said,
  }));
}
/** Whether `by` has said these words since `at`, whatever came after them. */
function wasSaid(
  { answers, talk }: Question,
  by: Who,
  words: string,
  as: "answer" | "remark",
  at: string,
) {
  if (as === "answer")
    return answers.some(
      (one, index) =>
        one.words === words &&
        sameWho(one.by, by) &&
        one.at >= at &&
        !answers.some(({ takesBack }) => takesBack === index + 1),
    );
  const before = new Date(Date.parse(at) - 1).toISOString();
  return talkSince(talk.places, talk.name, before).some(
    (one) => one.words === words && !one.does && sameWho(one.by, by),
  );
}
