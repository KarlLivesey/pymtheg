// SPDX-License-Identifier: MIT
/** Which answer an agent went by. When it reads an answered question, a small
 * file beside the question's talk on this machine says so, in the checkout it
 * works in. If something else stands at its next look it is told, once, since
 * what it does may rest on it; and whoever changes the answer reads who had
 * seen it. Only what a caller says an agent looked at is noted: reading the
 * questions (questions-read.ts) writes nothing. */
import { readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { hash } from "../shared/identity.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { projectRoot } from "./code-links-store.js";
import { bare } from "./plan-records-read.js";
import {
  conversation,
  questionFields,
  sameWho,
  type Answer,
  type Who,
} from "./question.js";
import { wordingOf } from "./question-together.js";
import { days, here, isClosed } from "./question-copies.js";
import {
  readTalkFile,
  talkFolder,
  talkName,
  talkNames,
  writeTalkFile,
} from "./question-talk-files.js";
import {
  findQuestion,
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";

const seenSchema = z.object({
  agent: z.string().min(1).max(120),
  /** The answer's title, and what tells it from another. */
  title: z.string(),
  answer: z.string(),
  at: z.iso.datetime(),
});
type Seen = z.infer<typeof seenSchema>;
/** An agent that has not looked for so long is not told any more. */
const keptForMs = 60 * days;

const ending = ".seen.json";
const fileOf = (agent: string) =>
  hash(agent.trim().toLowerCase()).slice(0, 12) + ending;
const idOfAnswer = (answer: Parameters<typeof wordingOf>[0] | undefined) =>
  answer && wordingOf(answer);

/** What agents have seen of a question in one checkout, by file. */
function seenIn(root: string, name: string): Map<string, Seen> {
  const seen = new Map<string, Seen>(),
    folder = talkFolder(here(root), name, false);
  for (const file of folder === null ? [] : readdirSync(folder)) {
    if (!file.endsWith(ending)) continue;
    const { data } = seenSchema.safeParse(readTalkFile(folder!, file));
    if (data) seen.set(file, data);
  }
  return seen;
}
function forget(root: string, name: string, file: string) {
  const folder = talkFolder(here(root), name, false)!;
  rmSync(join(folder, file), { force: true });
  // With nothing else in it, the folder was there for this alone.
  if (!readdirSync(folder).length) rmdirSync(folder);
}

/** The agents, in any checkout, that go by the answer that stands. */
export const whoSaw = (now: Reading, question: Question): string[] => {
  const { talk } = question,
    stands = idOfAnswer(question.answer);
  if (!stands) return [];
  const agents = now
    .checkouts()
    .of(talk.name)
    .roots.flatMap((root) => [...seenIn(root, talk.name).values()])
    .filter(({ answer }) => answer === stands)
    .map(({ agent }) => agent);
  return [...new Set(agents)];
};

/** An answer an agent had seen, and what became of it. */
export interface ChangedAnswer {
  question: string;
  title: string;
  youSaw: string;
  /** What stands now; none where the question is open again. */
  now?: string;
  by?: string;
  isTakenBack?: true;
}
/** Says what stands no more of the answers `agent` had seen in this checkout,
 * each once, and notes that it reads `question` now. What it changed itself it
 * is not told. */
export async function lookedAt(
  input: CodeLinkOptions,
  agent: string,
  question?: string,
): Promise<ChangedAnswer[]> {
  const root = await projectRoot(input.root),
    file = fileOf(agent),
    before = new Map<string, Seen>();
  try {
    for (const name of talkNames(here(root)))
      for (const [its, seen] of seenIn(root, name))
        if (Date.now() - Date.parse(seen.at) > keptForMs)
          forget(root, name, its);
        else if (its === file) before.set(name, seen);
    if (!before.size && question === undefined) return [];
    return await reading(input, (now) => {
      const read =
        question === undefined ? undefined : findQuestion(now, bare(question));
      const looked = new Map<string, Question>();
      if (read) looked.set(read.talk.name, read);
      for (const record of now.plan.records.ofKinds(questions))
        if (before.has(talkName(record.id, questionFields(record).asked))) {
          const one = questionFrom(now, record);
          looked.set(one.talk.name, one);
        }
      for (const one of before.size ? questionsElsewhere(now) : [])
        if (before.has(one.talk.name)) looked.set(one.talk.name, one);
      return [...looked].flatMap(([name, one]) => {
        const seen = before.get(name),
          answer = idOfAnswer(one.answer);
        if (seen?.answer === answer) return [];
        if (one.answer)
          writeTalkFile(here(root), name, file, {
            agent,
            title: one.answer.title,
            answer,
            at: new Date().toISOString(),
          });
        else forget(root, name, file);
        if (!seen) return [];
        const change = changedBy(one);
        return isOwn(change?.by, agent)
          ? []
          : [changed(one, seen, !!change?.takesBack)];
      });
    });
  } catch (error) {
    // Where nothing can be kept, nothing is told.
    if (isClosed(error)) return [];
    throw error;
  }
}
/** The last answer that changed what stands: neither a suggestion nor who only
 * agreed. None where the plan was changed by hand. */
function changedBy({ asked, answers, answer }: Question): Answer | undefined {
  const settled = (count: number) => {
    const { settled } = conversation(asked, answers.slice(0, count));
    return idOfAnswer(settled);
  };
  const stands = idOfAnswer(answer);
  let count = answers.length;
  if (settled(count) !== stands) return undefined;
  while (count && settled(count - 1) === stands) count--;
  return answers[count - 1];
}
const isOwn = (by: Who | undefined, name: string) =>
  sameWho(by, { name, is: "agent" }) ||
  (by?.passedOnBy !== undefined &&
    sameWho({ name: by.passedOnBy, is: "agent" }, { name, is: "agent" }));
const changed = (
  { record, answer }: Question,
  { title }: Seen,
  isTakenBack: boolean,
): ChangedAnswer => ({
  question: record.id,
  title: record.title,
  youSaw: title,
  ...(answer ? { now: answer.title } : {}),
  ...(answer?.by ? { by: answer.by.name } : {}),
  ...(isTakenBack ? { isTakenBack } : {}),
});
