// SPDX-License-Identifier: MIT
// Who accepted a decision or a risk and when, as its history has it: the last
// change that settled it. Nothing where that is not known.
import { settledStatuses } from "../../../src/architecture/plan-progress";
import type { RecordHistory } from "../../../src/shared/plan-changes";
import { object } from "../ArchitectureViewData";
import { savedByWords } from "../history/change-words";
import { recordPath } from "../history/RecordSteps";
import { dayName } from "../home/moment";
import { useRead } from "../home/useRead";

const isSettled = (data: unknown) =>
  object(data) &&
  typeof data.status === "string" &&
  settledStatuses.has(data.status);

export function useAcceptedBy(
  /** By its ID in the plan; null where it is not accepted by hand. */
  id: string | null,
  round: number | string,
): string {
  const { value } = useRead<RecordHistory>(
    id === null ? null : recordPath({ id }),
    round,
    id,
  );
  const step = value?.steps.find(
    ({ was, now }) => isSettled(now) && !isSettled(was),
  );
  // Without what it was before, it is not known that this save accepted it.
  if (!step || (step.was === undefined && step.change !== "new")) return "";
  const by = savedByWords(step);
  return by && `accepted ${by}, ${dayName(new Date(step.at), new Date())}`;
}
