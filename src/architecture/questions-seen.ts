// SPDX-License-Identifier: MIT
/** Which answer an agent went by. What an agent was shown of an answered
 * question is noted, a small file beside the question's talk on this machine,
 * in the checkout it works in. If something else stands at its next look it is
 * told, since what it did may rest on it; and whoever changes the answer reads
 * who had seen it. An agent that changes an answer moves its own note with it.
 * Reading the questions (questions-read.ts) writes nothing: the callers that
 * speak for an agent say what they showed.
 *
 * Better told twice than never: each note is on its own, and is moved only
 * with what is told of it. */
import { readdirSync, rmdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { isFileError } from "../shared/file-errors.js";
import { hash } from "../shared/identity.js";
import type { CodeLinkOptions } from "./code-links-types.js";
import { projectRoot } from "./code-links-store.js";
import { conversation, questionFields, type Who } from "./question.js";
import { days, here } from "./question-copies.js";
import {
  readTalkFile,
  talkFolder,
  talkName,
  talkNames,
  writeTalkFile,
} from "./question-talk-files.js";
import type { PlanItem } from "./schema.js";
import { wordingOf } from "./question-together.js";
import {
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";

const noteSchema = z.object({
  agent: z.string().min(1).max(120),
  /** The question's ID there, to find it by. */
  question: z.string(),
  /** The answer's title, and what tells it from another. */
  title: z.string(),
  answer: z.string(),
  at: z.iso.datetime(),
});
type Note = z.infer<typeof noteSchema>;
type Wording = Parameters<typeof wordingOf>[0];
/** An agent that has not looked for so long is not told any more. */
const keptForMs = 60 * days;
/** Most that is told at one look; the rest is at the next. */
const toldAtOnce = 50;

const ending = ".seen.json";
const fileOf = (agent: string) =>
  hash(agent.trim().toLowerCase()).slice(0, 12) + ending;
const isOld = ({ at }: Note) => Date.now() - Date.parse(at) > keptForMs;

/** Notes are kept beside the work: where a file cannot be read or written
 * nothing fails, and what was told is told again. */
function ifPossible(does: () => void) {
  try {
    does();
  } catch (error) {
    if (!isFileError(error)) throw error;
  }
}
/** The notes of a question in one checkout, by file. */
function notesIn(root: string, name: string): Map<string, Note> {
  const notes = new Map<string, Note>(),
    folder = talkFolder(here(root), name, false);
  for (const file of folder === null ? [] : readdirSync(folder)) {
    if (!file.endsWith(ending)) continue;
    const { data } = noteSchema.safeParse(readTalkFile(folder!, file));
    if (data) notes.set(file, data);
  }
  return notes;
}
/** A question, by its talk's name and by its ID here. */
interface Noted {
  name: string;
  question: string;
}
/** Notes what `agent` goes by now, or that it goes by nothing. */
function note(
  root: string,
  { name, question }: Noted,
  agent: string,
  answer: Wording | undefined,
) {
  const file = fileOf(agent);
  if (answer)
    return writeTalkFile(here(root), name, file, {
      agent,
      question,
      title: answer.title,
      answer: wordingOf(answer),
      at: new Date().toISOString(),
    });
  const folder = talkFolder(here(root), name, false);
  if (folder === null) return;
  rmSync(join(folder, file), { force: true });
  // With nothing else in it, the folder was there for this alone.
  if (!readdirSync(folder).length) rmdirSync(folder);
}

/** What an agent has seen of a question in this checkout. */
export function noteOf(root: string, name: string, agent: string) {
  const folder = talkFolder(here(root), name, false);
  const { data } = noteSchema.safeParse(
    folder === null ? undefined : readTalkFile(folder, fileOf(agent)),
  );
  return data && !isOld(data) ? data : undefined;
}
/** The agent that says something: itself, or what a person told it. */
export const agentOf = ({ is, name, passedOnBy }: Who) =>
  is === "agent" ? name : passedOnBy;
/** The agents, in any checkout, that go by the answer that stands. The one
 * that changes it here (`by`) is not among them; another of the same name
 * elsewhere is. */
export function whoSaw(now: Reading, question: Question, by: Who): string[] {
  const { talk, answer } = question,
    self = agentOf(by);
  if (!answer) return [];
  const stands = wordingOf(answer),
    own = self && fileOf(self);
  const agents = now
    .checkouts()
    .of(talk.name)
    .roots.flatMap((root) =>
      [...notesIn(root, talk.name)].flatMap(([file, one]) =>
        one.answer !== stands ||
        isOld(one) ||
        (root === now.root && file === own)
          ? []
          : [one.agent],
      ),
    );
  return [...new Set(agents)];
}
/** Moves the note of an agent that said something: with what it changed, it
 * knows what stands. Where it changed nothing it was shown what stands; but a
 * note of something else stays, for it has yet to be told of that. */
export function saidSomething(
  root: string,
  noted: Noted,
  by: Who,
  before: Wording | undefined,
  after: Wording | undefined,
) {
  const agent = agentOf(by);
  if (!agent) return;
  const isChanged =
    (before && wordingOf(before)) !== (after && wordingOf(after));
  ifPossible(() => {
    if (isChanged || (after && !notesIn(root, noted.name).has(fileOf(agent))))
      note(root, noted, agent, after);
  });
}

/** An answer an agent had seen, and what became of it. */
export interface ChangedAnswer {
  question: string;
  title: string;
  youSaw: string;
  /** What stands now; none where nothing does. */
  now?: string;
  by?: string;
  isTakenBack?: true;
  /** The question itself was withdrawn. */
  isWithdrawn?: true;
  /** The version has dropped the question, or switched it off. */
  isDropped?: true;
}
/** Tells `agent` what stands no more of the answers it had seen in this
 * checkout, and notes what it was `shown` now. To be called once that has been
 * read. */
export async function lookedAt(
  input: CodeLinkOptions,
  agent: string,
  shown: readonly Question[],
): Promise<ChangedAnswer[]> {
  const root = await projectRoot(input.root),
    file = fileOf(agent),
    known = new Map<string, Note>(),
    told: ChangedAnswer[] = [];
  for (const name of talkNames(here(root)))
    ifPossible(() => {
      const own = notesIn(root, name).get(file);
      if (own && isOld(own))
        note(root, { name, question: own.question }, agent, undefined);
      else if (own) known.set(name, own);
    });
  const look = (question: Question, isShown: boolean) => {
    const { answer, talk } = question,
      seen = known.get(talk.name);
    if ((!seen && !isShown) || seen?.answer === (answer && wordingOf(answer)))
      return;
    if (seen && told.length === toldAtOnce) return;
    if (seen) told.push(changed(question, seen));
    const noted = { name: talk.name, question: question.record.id };
    ifPossible(() => note(root, noted, agent, answer));
  };
  for (const question of shown) {
    look(question, true);
    known.delete(question.talk.name);
  }
  // What was not on the page: read only if this agent had seen any of it.
  if (known.size)
    await reading(input, (now) => {
      const nameOf = (record: PlanItem) =>
        talkName(record.id, questionFields(record).asked);
      const lookHere = (record: PlanItem | undefined) => {
        if (record?.kind !== "question" || !known.has(nameOf(record))) return;
        look(questionFrom(now, record), false);
        known.delete(nameOf(record));
      };
      for (const { question } of [...known.values()])
        lookHere(now.plan.records.record(question));
      // One of another worktree; or Git has brought it here since.
      if (known.size)
        for (const question of questionsElsewhere(now)) {
          look(question, false);
          known.delete(question.talk.name);
        }
      if (known.size)
        for (const record of now.plan.records.ofKinds(questions))
          lookHere(record);
    });
  return told;
}
function changed(
  { record, asked, answers, answer, setAside }: Question,
  { title, answer: seen }: Note,
): ChangedAnswer {
  // Taken back is what was settled until the last answer took it back.
  const { settled } = conversation(asked, answers.slice(0, -1));
  const isTakenBack =
    !!answers.at(-1)?.takesBack && !!settled && wordingOf(settled) === seen;
  return {
    question: record.id,
    title: record.title,
    youSaw: title,
    ...(answer ? { now: answer.title } : {}),
    ...(answer?.by ? { by: answer.by.name } : {}),
    ...(setAside
      ? setAside === "withdrawn"
        ? { isWithdrawn: true }
        : { isDropped: true }
      : isTakenBack
        ? { isTakenBack }
        : {}),
  };
}
