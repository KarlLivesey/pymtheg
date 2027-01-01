// SPDX-License-Identifier: MIT
// What one can set a record to, each word once.
import {
  codeKinds,
  keptCodeStatuses,
} from "../../../src/architecture/plan-status";
import { answeredInWords } from "../../../src/architecture/plan-progress";
import {
  planItemSchema,
  type PlanItem,
} from "../../../src/architecture/schema";
import { shownItemState } from "../ui/state";

/** The statuses a record of this kind keeps, and its own, in the words the
 * list has for them: of several that are said alike its own, else the first.
 * Code says of itself whether it is done, and a question is answered in words
 * or by a decision. */
export function statusChoices(
  kind: string,
  own: string,
  isVersionOpen = false,
): { status: PlanItem["status"]; word: string; isKept: boolean }[] {
  const wordOf = (status: string) =>
    shownItemState(status, kind, isVersionOpen).word;
  const choices = new Map<string, PlanItem["status"]>([
    [wordOf(own), own as PlanItem["status"]],
  ]);
  const isKept = (status: string) =>
    kind === "question"
      ? ["proposed", answeredInWords, "superseded"].includes(status)
      : !codeKinds.has(kind) || keptCodeStatuses.has(status);
  const all = planItemSchema.shape.status.options;
  for (const status of all)
    if (isKept(status) && !choices.has(wordOf(status)))
      choices.set(wordOf(status), status);
  return [...choices]
    .map(([word, status]) => ({ status, word, isKept: isKept(status) }))
    .sort((a, b) => all.indexOf(a.status) - all.indexOf(b.status));
}
