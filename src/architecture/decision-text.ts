// SPDX-License-Identifier: MIT
import { hash } from "../shared/identity.js";
import { settledStatuses } from "./plan-progress.js";
import type { PlanItem } from "./schema.js";

/** The wording agreed to. Renaming an ID or changing the owner leaves it alone. */
export const decisionText = (item: PlanItem) =>
  JSON.stringify([item.title, item.detail, item.acceptance]);

type Previous = NonNullable<PlanItem["previousDecision"]>;
const settled = (status: PlanItem["status"]): status is Previous["status"] =>
  settledStatuses.has(status);

/** Apply to a copy at save time. A full form echoes the old status even
 * when the wording changes. Only a subsequent acceptance settles that
 * edit. The previous checkpoint holds the full text, even after a rename. */
export function updateDecision(
  before: PlanItem | undefined,
  item: PlanItem,
  revision: string,
) {
  delete item.previousDecision;
  if (item.kind !== "decision" || before?.kind !== "decision") return;
  if (settled(before.status)) {
    if (!settled(item.status)) return;
    const text = decisionText(before);
    if (text === decisionText(item)) return;
    item.previousDecision = {
      revision,
      id: before.id,
      status: before.status,
      textHash: hash(text),
    };
    item.status = "proposed";
    return;
  }
  const previous = before.previousDecision;
  if (!previous) return;
  const text = decisionText(item);
  // A recovered draft can echo an old settled status over a newer edit.
  // Accept only the saved wording, or restore the original agreement.
  if (settled(item.status)) {
    if (text === decisionText(before)) return;
  } else if (item.status !== "proposed") return;
  if (hash(text) === previous.textHash) item.status = previous.status;
  else {
    item.status = "proposed";
    item.previousDecision = previous;
  }
}
