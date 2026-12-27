// SPDX-License-Identifier: MIT
/** What is new to an agent among the questions and the feedback, for it to be told beside
 * something else it asked for. It is told what happened since: what it was not
 * told, has not seen (questions-seen.ts) and did not do itself. The line names
 * the question and says to read it. To be told is not to have looked: no note
 * is moved. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { allFeedback, type Feedback } from "./feedback-read.js";
import { days } from "./question-copies.js";
import { idOf, wordingOf } from "./question-together.js";
import {
  isYours,
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";
import { isBy, noteOf, turnOf } from "./questions-seen.js";

/** What one connection has been told. */
export interface News {
  /** The agents that have given their name over it (`heardFrom`). */
  readonly names: Set<string>;
  /** What it was told of the answers, by the name of a question's talk. */
  readonly told: Map<string, Told>;
  /** What was said last when it was told that a question waits. */
  readonly waits: Map<string, string>;
  /** No look before this time. */
  nextLook: number;
  readonly clock: () => number;
}
/** What stood when an agent was told, or looked: which answer brought it
 * (`turnOf`), its wording and its title, without the last two if none did. */
interface Known {
  turn?: string | undefined;
  answer?: string | undefined;
  title?: string | undefined;
}
interface Told extends Known {
  /** When its note was written that it had by then: with another one it has
   * looked since. */
  noteAt: string | undefined;
}
interface Piece {
  line: string;
  /** Marks it as told. */
  mark: () => void;
}
export const noNews = (clock: () => number = Date.now): News => ({
  names: new Set(),
  told: new Map(),
  waits: new Map(),
  nextLook: 0,
  clock,
});
export const heardFrom = ({ names }: News, agent: string) =>
  void names.add(agent.trim().toLowerCase());
const atMostEvery = 60_000,
  /** So many times as long as a look took: about 1% of the time, at most. */
  restAfterLook = 100,
  shown = 3;
/** An answer from before that is no news, though nobody has read it. */
const newForMs = 14 * days;

/** At most a few lines, once a minute at most; else none. They are news until
 * the caller has passed them on, and marks them (`markTold`). */
export async function newsFor(
  news: News,
  input: CodeLinkOptions,
): Promise<{ lines: string[]; markTold: () => void }> {
  const start = news.clock();
  if (start < news.nextLook) return { lines: [], markTold: () => {} };
  // Before anything is read: another call meanwhile does not look as well.
  news.nextLook = start + atMostEvery;
  // With several names it is not known whose call this is.
  const [agent, ...others] = news.names;
  const name = others.length ? undefined : agent;
  const pieces = await reading(input, (now) => {
    const all = [
      ...[...now.plan.records.ofKinds(questions)].map((one) =>
        questionFrom(now, one),
      ),
      ...questionsElsewhere(now),
    ];
    const found = [
      ...all.map((one) => ({
        last: one.last,
        piece:
          (name && ofAnswer(news, now, one, name)) ||
          ofWaiting(news, openQuestion(one), name),
      })),
      ...allFeedback(now.root).map((one) => ({
        last: one.last,
        piece: ofWaiting(news, openFeedback(one), name),
      })),
    ];
    return found
      .sort((a, b) => ((a.last.at ?? "") > (b.last.at ?? "") ? -1 : 1))
      .flatMap(({ piece }) => piece ?? []);
  });
  const end = news.clock();
  news.nextLook = end + Math.max(atMostEvery, (end - start) * restAfterLook);
  const lines = pieces.slice(0, shown).map(({ line }) => line),
    more = pieces.length - shown;
  if (more > 0) lines.push(`And ${more} more: list the questions.`);
  const markTold = () => {
    for (const { mark } of pieces) mark();
  };
  return { lines, markTold };
}
/** In one line, and without the quotes that would end it: a title is somebody's
 * words, and must not read as another piece of news. */
const quoted = (title: string) => {
  const line = title.replace(/[\s\p{C}]+/gu, " ").replace(/[“”„"]/g, "'");
  return `“${[...line].slice(0, 120).join("")}”`;
};
const named = ({ record }: Question) => `${record.id} ${quoted(record.title)}`;

/** Something else stands than what the agent goes by. */
function ofAnswer(
  { told, clock }: News,
  now: Reading,
  question: Question,
  agent: string,
): Piece | undefined {
  const { asked, answers, answer, said, talk } = question,
    { name } = talk;
  const before = told.get(name),
    note = noteOf(now.root, name, agent);
  // The later of the two: what it saw, or what it was told.
  const goesBy: Known | undefined =
    note && note.at !== before?.noteAt ? note : before;
  const isAwaited =
    !!answer &&
    !question.owner &&
    isBy(asked.by, agent) &&
    clock() - Date.parse(answer.at ?? "") < newForMs;
  if (!goesBy && !isAwaited) return undefined;
  const turn = turnOf(question),
    wording = answer && wordingOf(answer),
    // A note of an earlier release says what stood, and not which answer.
    isUnsaid = goesBy?.turn === undefined && goesBy?.answer !== undefined,
    isSameTurn = !!goesBy && (isUnsaid || goesBy.turn === turn);
  if (isSameTurn && goesBy.answer === wording) return undefined;
  const mark = () =>
    void told.set(name, {
      turn,
      answer: wording,
      title: answer?.title,
      noteAt: note?.at,
    });
  const by = answers.find((one) => idOf(one) === turn)?.by;
  if (
    !isSameTurn &&
    isBy(by, agent) &&
    wording === (said.settled && wordingOf(said.settled))
  ) {
    // Its own doing.
    mark();
    return undefined;
  }
  const last = goesBy?.title;
  if (last !== undefined && last !== answer?.title)
    return {
      line: `${named(question)}: ${quoted(last)} stands no more. Read it.`,
      mark,
    };
  if (!answer) return undefined;
  // Without another answer it was the plan that changed.
  const who =
    answer.by && !isSameTurn ? quoted(answer.by.name).slice(1, -1) : "The plan";
  return { line: `${who} answered ${named(question)}. Read it.`, mark };
}
/** What waits, a question or feedback alike. */
interface Open extends Pick<Question, "waitsFor" | "speaker" | "last"> {
  id: string;
  title: string;
  /** Its talk's name. */
  name: string;
  /** How much was said of it so far. */
  count: number;
}
const openQuestion = ({ record, talk, answers, ...one }: Question): Open => ({
  ...one,
  id: record.id,
  title: record.title,
  name: talk.name,
  count: answers.length,
});
const openFeedback = ({ folder, said, speaker, ...one }: Feedback): Open => ({
  ...one,
  speaker,
  name: folder,
  count: said.length,
});
/** It waits for this agent, or for any, and it was not the last who wrote. */
function ofWaiting(
  { waits }: News,
  { id, title, name, count, waitsFor, speaker, last }: Open,
  agent: string | undefined,
): Piece | undefined {
  if (
    waitsFor === null ||
    (agent !== undefined && isBy(last.by, agent)) ||
    !isYours(waitsFor, speaker, {
      is: "agent",
      ...(agent ? { name: agent } : {}),
    })
  )
    return undefined;
  const said = `${count} ${last.at ?? ""}`;
  if (waits.get(name) === said) return undefined;
  const whom = ["agent", "anyone"].includes(waitsFor)
    ? "an agent"
    : quoted(waitsFor).slice(1, -1);
  return {
    line: `${id} ${quoted(title)} waits for ${whom}. Read it.`,
    mark: () => void waits.set(name, said),
  };
}
