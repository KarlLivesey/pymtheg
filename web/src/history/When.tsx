// SPDX-License-Identifier: MIT
import type { PlanChange } from "../../../src/shared/plan-changes";
import { clock } from "../home/moment";
import { savedByWords } from "./change-words";

/** One that is new was made by who made it: who changed it last, its words
 * say. */
const isChangedSince = (change: PlanChange) =>
  change.is === "record" && change.change === "new" && change.times > 1;
/** At the end of a line of the history: who saved it, and at what time. */
export const When = ({ change }: { change: PlanChange }) => (
  <small className="history-when">
    {change.by && !isChangedSince(change) && `${savedByWords(change.by)}, `}
    <time dateTime={change.at}>{clock(new Date(change.at))}</time>
  </small>
);
