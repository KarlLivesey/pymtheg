// SPDX-License-Identifier: MIT
// A save whose answer never came: whether the record is as it would have left
// it is seen by what the save was to change.
import {
  newLinkSourceFields,
  type PlanItem,
} from "../../../src/architecture/schema";
import { sameSortedJson } from "../../../src/shared/order";

/** Said with a save only: the stored record never has them. */
const notStored: ReadonlySet<string> = new Set([
  ...newLinkSourceFields,
  "sourceReviewSelection",
  "sourceReviewSnapshot",
]);

/** Written by the server along with what one saved. */
const ofServer: ReadonlySet<string> = new Set([
  ...notStored,
  "linkBaselines",
  "sourceExpectations",
  "sourceRoots",
  "sourceHashes",
  "previousDecision",
  "previousIds",
]);
/** Whether nobody else changed the record since it was sent. A decision in
 * other words is proposed again by itself. */
export const isJustAsSent = (sent: PlanItem, now: PlanItem) =>
  [...new Set([...Object.keys(sent), ...Object.keys(now)])].every(
    (key) =>
      ofServer.has(key) ||
      (key === "status" && !!now.previousDecision) ||
      sameSortedJson(sent[key], now[key]),
  );

/** What a save says it saw of designs, by which the server keeps what is
 * expected of them. */
const seenOf = (sent: PlanItem): Record<string, string> =>
  Object.assign(
    {},
    ...[
      sent.sourceReviewSelection,
      ...Object.values(sent.sourceSelections ?? {}),
    ].map((selection) => selection?.expectations),
  ) as Record<string, string>;

export function whatStands(
  before: PlanItem,
  sent: PlanItem,
  now: PlanItem,
): "kept" | "not kept" | "another" | "not known" {
  const changed = [
    ...new Set([...Object.keys(before), ...Object.keys(sent)]),
  ].filter(
    (key) => !notStored.has(key) && !sameSortedJson(before[key], sent[key]),
  );
  const isAs = (item: PlanItem) =>
    changed.every((key) => sameSortedJson(now[key], item[key]));
  const expected = (item: PlanItem, id: string) =>
    item.sourceExpectations?.[id];
  const seen = Object.entries(seenOf(sent)).filter(
    ([id, hash]) => expected(before, id) !== hash,
  );
  // Nothing would tell a record that was saved from one that was not.
  if (!changed.length && !seen.length) return "not known";
  if (isAs(sent) && seen.every(([id, hash]) => expected(now, id) === hash))
    return "kept";
  return isAs(before) &&
    seen.every(([id]) => expected(now, id) === expected(before, id))
    ? "not kept"
    : "another";
}
