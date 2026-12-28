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
