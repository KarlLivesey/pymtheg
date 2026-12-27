// SPDX-License-Identifier: MIT
/** What is new to an agent among the questions, for it to be told beside
 * something else it asked for. It is told what differs from what it has seen
 * (questions-seen.ts) or was told before, each once; the line names the question
 * and says to read it. To be told is not to have looked: no note is moved. */
import type { CodeLinkOptions } from "./code-links-types.js";
import { days } from "./question-copies.js";
import { wordingOf } from "./question-together.js";
import {
  isYours,
  questionFrom,
  questions,
  questionsElsewhere,
  reading,
  type Question,
  type Reading,
} from "./questions-read.js";
import { agentOf, noteOf } from "./questions-seen.js";

/** What one connection has been told. */
export interface News {
  /** The agents that have given their name over it. */
  readonly names: Set<string>;
  readonly told: Map<string, Believed>;
  /** No look before this time. */
  nextLook: number;
  readonly clock: () => number;
}
/** What an agent takes for the answer. */
interface Believed {
  title: string;
  answer: string | undefined;
  /** What it had seen when it was told: another by now counts more. */
  seen: string | undefined;
}
export const noNews = (clock: () => number = Date.now): News => ({
  names: new Set(),
  told: new Map(),
  nextLook: 0,
  clock,
});
const atMostEvery = 60_000,
  /** So many times as long as a look took: about 1% of the time, at most. */
  restAfterLook = 100,
  shown = 3;
/** An answer from before that is no news, though nobody has read it. */
const newForMs = 14 * days;

/** At most a few lines, once a minute at most; else none. */
export async function newsFor(
  news: News,
  input: CodeLinkOptions,
): Promise<string[]> {
  const start = news.clock();
  if (start < news.nextLook) return [];
  // Before anything is read: another call meanwhile does not look as well.
  news.nextLook = start + atMostEvery;
  // With several names it is not known whose call this is.
  const [agent, ...others] = news.names;
  const name = others.length ? undefined : agent;
  const lines = await reading(input, (now) =>
    [
      ...[...now.plan.records.ofKinds(questions)].map((one) =>
        questionFrom(now, one),
      ),
      ...questionsElsewhere(now),
    ]
      .sort((a, b) => ((a.last.at ?? "") > (b.last.at ?? "") ? -1 : 1))
      .flatMap((one) => newOf(news, now, one, name) ?? []),
  );
  const end = news.clock();
  news.nextLook = end + Math.max(atMostEvery, (end - start) * restAfterLook);
  const more = lines.length - shown;
  return more > 0
    ? [...lines.slice(0, shown), `And ${more} more: list the questions.`]
    : lines;
}
function newOf(
  news: News,
  now: Reading,
  question: Question,
  agent: string | undefined,
): string | undefined {
  const { record, asked, answers, answer, waitsFor, speaker, last, talk } =
    question;
  const title = record.title.slice(0, 120),
    named = `${record.id} “${title}”`;
  if (agent) {
    const key = JSON.stringify([agent.toLowerCase(), talk.name]),
      note = noteOf(now.root, talk.name, agent),
      told = news.told.get(key),
      believed = told && told.seen === note?.answer ? told : note;
    const stands = answer && wordingOf(answer);
    const isAnswered =
      !!answer &&
      !question.owner &&
      asked.by !== undefined &&
      agentOf(asked.by)?.toLowerCase() === agent.toLowerCase() &&
      news.clock() - Date.parse(answer.at ?? "") < newForMs;
    if (believed ? believed.answer !== stands : isAnswered) {
      news.told.set(key, {
        title: answer?.title ?? "",
        answer: stands,
        seen: note?.answer,
      });
      return believed?.answer === undefined
        ? `${answer?.by?.name ?? "The plan"} answered ${named}. Read it.`
        : `${named}: “${believed.title.slice(0, 120)}” stands no more. Read it.`;
    }
  }
  if (
    waitsFor === null ||
    !isYours(waitsFor, speaker, {
      is: "agent",
      ...(agent ? { name: agent } : {}),
    })
  )
    return undefined;
  const said = `${answers.length} ${last.at ?? ""}`;
  if (news.told.get(talk.name)?.answer === said) return undefined;
  news.told.set(talk.name, { title, answer: said, seen: undefined });
  return `${named} waits for ${["agent", "anyone"].includes(waitsFor) ? "an agent" : waitsFor}. Read it.`;
}
