// SPDX-License-Identifier: MIT
// Where the new record in the form is to go, kept in this tab beside its draft.
// It is no part of the draft: an earlier release refuses one with a field that
// it does not know, and can then keep none.
import { keepInTab, readFromTab } from "../tab-store";

/** Where a new record is to go, as it was chosen while it is written. */
export interface NewPlace {
  /** Into the open version. */
  isPlanned: boolean;
  /** Its group there; without one, that of the record `beside` it. */
  group?: string | undefined;
  beside?: string | undefined;
}
const name = "draft-place";
/** Without one, what is kept is let go: its draft is saved or thrown away. */
export const keepDraftPlace = (place?: NewPlace) =>
  keepInTab(name, place ?? null);
/** For a draft that came from elsewhere: what the line would choose. */
export const draftPlace = () =>
  (readFromTab(name) as NewPlace | null | undefined) ?? { isPlanned: true };
