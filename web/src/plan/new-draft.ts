// SPDX-License-Identifier: MIT
// The new record that is being written, until it is kept or thrown away.
import type { PlanItem } from "../../../src/architecture/schema";
import { draftsIn } from "../drafts";

export interface NewDraft {
  /** What it is called. */
  words: string;
  kind: PlanItem["kind"];
  group: string;
  /** It goes into the open version. */
  isPlanned: boolean;
}
const drafts = draftsIn<NewDraft>("new-record");
const of = "";
export const useNewDraft = () => drafts.useDraft(of);
export const keepNewDraft = (draft: NewDraft) => drafts.keep(of, draft);
export const dropNewDraft = (draft: NewDraft | undefined) =>
  drafts.drop(of, draft);

/** What one adds in a line, as one would say it; of the others the form
 * knows more. */
export const newKinds: readonly (readonly [PlanItem["kind"], string])[] = [
  ["requirement", "Something to build"],
  ["decision", "A decision"],
  ["risk", "A risk"],
  ["component", "A part of the system"],
  ["function", "A function"],
  ["test", "A test"],
];
