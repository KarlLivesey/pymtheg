// SPDX-License-Identifier: MIT
// What was answered to a question about a decision or a risk that is still
// open: it says more of that than that nobody has accepted it.
import {
  recordsAbout,
  questionFields,
  turnsOf,
} from "../architecture/question.js";
import {
  questionFrom,
  questions,
  readingOf,
} from "../architecture/questions-read.js";
import type { AnsweredAbout } from "../shared/answered-line.js";
import { read, type PlanStanding } from "./plan-standing.js";

/** By the record's ID in the plan: the last answer that stands, as the
 * question's own page has it. None of a question that waits again, is out of the
 * plan, or whose answer the plan has changed since. Only the questions about one
 * of them are read whole. */
export function answeredAbout(
  standing: PlanStanding,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlyMap<string, AnsweredAbout>> {
  const asked = new Set(ids),
    found = new Map<string, { at: string; answered: AnsweredAbout }>();
  if (!asked.size) return Promise.resolve(new Map());
  return read(standing, signal, (plan, code) => {
    const now = readingOf(standing.root, plan, { store: standing.store, code });
    for (const record of plan.records.ofKinds(questions)) {
      const fields = questionFields(record),
        about = recordsAbout(turnsOf(fields.asked, fields.answers)).filter(
          (id) => asked.has(id),
        );
      if (!about.length) continue;
      const { answer, waitsFor, stands } = questionFrom(now, record);
      if (stands !== "answered" || waitsFor !== null || !answer?.by) continue;
      const { by, title, isTold, at = "" } = answer,
        answered: AnsweredAbout = {
          question: record.title,
          by: by.name,
          isAgents: by.is === "agent",
          ...(by.passedOnBy ? { passedOnBy: by.passedOnBy } : {}),
          isTold: !!isTold,
          words: title,
        };
      for (const id of about)
        if (at >= (found.get(id)?.at ?? "")) found.set(id, { at, answered });
    }
    return new Map([...found].map(([id, { answered }]) => [id, answered]));
  });
}
