// SPDX-License-Identifier: MIT
/** What was answered to the questions about a decision or a risk that is open.
 * It is told where that one is shown, and decides nothing: a person accepts it
 * in the plan. */
import { settledStatuses, statusSettled } from "./plan-progress.js";
import { bare } from "./plan-records-read.js";
import type { Who } from "./question.js";
import { questionFrom, type Reading } from "./questions-read.js";

export interface AnswerAbout {
  question: string;
  title: string;
  /** In one line. */
  answer: string;
  /** None where the plan says it, and nobody gave it as an answer. */
  by?: Who;
}
const mostTold = 3;
/** The answers that stand, as each question is read, those asked last first.
 * None for a record that its own status settles. */
export function answersAbout(now: Reading, id: string): AnswerAbout[] {
  const { records } = now.plan,
    facts = records.progressFacts(id);
  if (
    !facts ||
    !statusSettled.has(facts.kind) ||
    settledStatuses.has(facts.status) ||
    facts.status === "superseded" ||
    now.isPutAway(id)
  )
    return [];
  const into = records
      .connectionsInto(id)
      .filter(({ kind }) => kind === "supports")
      .map(({ from }) => bare(from)),
    // It waits for the one that cannot be built without the answer.
    waitsFor = (records.record(id)?.links ?? [])
      .filter(({ kind }) => kind === "depends-on")
      .map(({ target }) => bare(target));
  return [...new Set([...into, ...waitsFor])]
    .reverse()
    .flatMap((question) => {
      const record =
        records.progressFacts(question)?.kind === "question"
          ? records.record(question)
          : undefined;
      if (!record) return [];
      const { stands, answer } = questionFrom(now, record);
      return stands === "answered" && answer
        ? [
            {
              question,
              title: record.title,
              answer: answer.title,
              ...(answer.by ? { by: answer.by } : {}),
            },
          ]
        : [];
    })
    .slice(0, mostTold);
}
