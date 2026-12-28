// SPDX-License-Identifier: MIT
// What is being written in a record's own place, by record and field, until it
// is kept or thrown away.
import { draftsIn } from "../drafts";

export interface Edit {
  words: string;
  /** What stood there when it was opened. */
  was: string;
  /** On its way to be kept: what stands there is shown as it will be. */
  isSent?: boolean;
  /** Why it was not kept. */
  refused?: {
    reason: string;
    /** Someone else changed the record: their text stands now. */
    elsewhere: boolean;
    /** Nobody could say whether it was kept. */
    isUnknown?: boolean;
  };
  /** Opened by a press: the field takes the focus. */
  isAsked?: boolean;
}

export const editOf = (record: string, field: string) => `${record} ${field}`;

const edits = draftsIn<Edit>("edits", {
  isGone: () => false,
  asLeft: ({ words, was, refused }) =>
    words === was
      ? undefined
      : // What was on its way when the page went may not have arrived.
        { words, was, ...(refused ? { refused } : {}) },
});
export const useEdit = edits.useDraft;
export const editNow = edits.now;
export const keepEdit = edits.keep;
export const dropEdit = edits.drop;
/** Opens a field with what stands there. */
export const beginEdit = (of: string, was: string, words = was) =>
  edits.keep(of, { words, was, isAsked: true });
