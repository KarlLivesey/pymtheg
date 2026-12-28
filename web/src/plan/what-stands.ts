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

export function whatStands(
  before: PlanItem,
  sent: PlanItem,
  now: PlanItem,
): "kept" | "not kept" | "another" {
  const changed = [
    ...new Set([...Object.keys(before), ...Object.keys(sent)]),
  ].filter(
    (key) => !notStored.has(key) && !sameSortedJson(before[key], sent[key]),
  );
  const isAs = (item: PlanItem) =>
    changed.every((key) => sameSortedJson(now[key], item[key]));
  return isAs(sent) ? "kept" : isAs(before) ? "not kept" : "another";
}
