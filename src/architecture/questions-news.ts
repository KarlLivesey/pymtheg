// SPDX-License-Identifier: MIT
/** What is new to an agent among the questions, for it to be told beside
 * something else it asked for. It is told what happened since: what it was not
 * told, has not seen (questions-seen.ts) and did not do itself. The line names
 * the question and says to read it. To be told is not to have looked: no note
 * is moved. */
import type { CodeLinkOptions } from "./code-links-types.js";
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
  /** By the name of a question's talk. */
  readonly told: Map<string, Told>;
  /** No look before this time. */
  nextLook: number;
  readonly clock: () => number;
}
/** How far the agent knows a question. */
interface Told {
  /** What stood, and the answer that brought it (`turnOf`): the plan can be
   * changed without one. */
  stood?: string;
  /** Its title, for the line that it stands no more. */
  title?: string | undefined;
  /** What it had seen by then: another by now counts more. */
  seen?: string | undefined;
  /** What was said last, when it was told that the question waits. */
  waits?: string;
}
interface Piece {
  line: string;
  name: string;
  told: Told;
}
export const noNews = (clock: () => number = Date.now): News => ({
  names: new Set(),
  told: new Map(),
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
 * the caller has passed them on, and says so (`toldThem`). */
export async function newsFor(
  news: News,
  input: CodeLinkOptions,
): Promise<{ lines: string[]; pieces: Piece[] }> {
  const start = news.clock();
  if (start < news.nextLook) return { lines: [], pieces: [] };
  // Before anything is read: another call meanwhile does not look as well.
  news.nextLook = start + atMostEvery;
  // With several names it is not known whose call this is.
  const [agent, ...others] = news.names;
  const name = others.length ? undefined : agent;
  const pieces = await reading(input, (now) =>
    [
      ...[...now.plan.records.ofKinds(questions)].map((one) =>
        questionFrom(now, one),
      ),
      ...questionsElsewhere(now),
    ]
      .sort((a, b) => ((a.last.at ?? "") > (b.last.at ?? "") ? -1 : 1))
      .flatMap(
        (one) =>
          (name && ofAnswer(news, now, one, name)) ||
          (ofWaiting(news, one, name) ?? []),
      ),
  );
  const end = news.clock();
  news.nextLook = end + Math.max(atMostEvery, (end - start) * restAfterLook);
  const lines = pieces.slice(0, shown).map(({ line }) => line),
    more = pieces.length - shown;
  if (more > 0) lines.push(`And ${more} more: list the questions.`);
  return { lines, pieces };
}
/** The lines are in an answer that goes out. */
export function toldThem({ told }: News, pieces: readonly Piece[]) {
  for (const piece of pieces) told.set(piece.name, piece.told);
}
/** In one line, and without the quotes that would end it: a title is somebody's
 * words, and must not read as another piece of news. */
const quoted = (title: string) => {
  const line = title.replace(/[\s\p{C}]+/gu, " ").replace(/[“”„"]/g, "'");
  return `“${[...line].slice(0, 120).join("")}”`;
};
const named = ({ record }: Question) => `${record.id} ${quoted(record.title)}`;

/** Something else stands, or the same again. */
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
  const isAwaited =
    !!answer &&
    !question.owner &&
    isBy(asked.by, agent) &&
    clock() - Date.parse(answer.at ?? "") < newForMs;
  if (before?.stood === undefined && !note && !isAwaited) return undefined;
  const turn = turnOf(question),
    wording = answer && wordingOf(answer),
    stood = JSON.stringify([turn, wording]);
  if (before?.stood === stood) return undefined;
  const knows: Told = {
    ...before,
    stood,
    title: answer?.title,
    seen: note?.turn,
  };
  const hasSeen =
    !!note &&
    note.answer === wording &&
    // A note of an earlier release has no turn.
    (note.turn === turn || (note.turn === undefined && !before?.stood));
  const by = answers.find((one) => idOf(one) === turn)?.by;
  const isOwnDoing =
    isBy(by, agent) && wording === (said.settled && wordingOf(said.settled));
  if (hasSeen || isOwnDoing) {
    told.set(name, knows);
    return undefined;
  }
  const last =
    before?.stood !== undefined && before.seen === note?.turn
      ? before.title
      : note?.title;
  const line =
    last !== undefined && last !== answer?.title
      ? `${named(question)}: ${quoted(last)} stands no more. Read it.`
      : answer &&
        `${answer.by ? quoted(answer.by.name).slice(1, -1) : "The plan"} answered ${named(question)}. Read it.`;
  return line === undefined ? undefined : { line, name, told: knows };
}
/** It waits for this agent, or for any. */
function ofWaiting(
  { told }: News,
  question: Question,
  agent: string | undefined,
): Piece | undefined {
  const { answers, waitsFor, speaker, last, talk } = question,
    { name } = talk;
  if (
    waitsFor === null ||
    !isYours(waitsFor, speaker, {
      is: "agent",
      ...(agent ? { name: agent } : {}),
    })
  )
    return undefined;
  const before = told.get(name),
    waits = `${answers.length} ${last.at ?? ""}`;
  if (before?.waits === waits) return undefined;
  const whom = ["agent", "anyone"].includes(waitsFor)
    ? "an agent"
    : quoted(waitsFor).slice(1, -1);
  return {
    line: `${named(question)} waits for ${whom}. Read it.`,
    name,
    told: { ...before, waits },
  };
}
