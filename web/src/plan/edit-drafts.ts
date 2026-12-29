// SPDX-License-Identifier: MIT
// What is being written in a record's own place, by record and field, until it
// is kept or thrown away.
import { draftsIn } from "../drafts";
import { countSaving } from "../ui/saving";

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
  /** It came back with the page, and nobody has written on it since. */
  isBack?: boolean;
}

export const editOf = (record: string, field: string) => `${record} ${field}`;

const edits = draftsIn<Edit>("edits", {
  isGone: () => false,
  asLeft: ({ words, was, refused }) =>
    words === was
      ? undefined
      : // What was on its way when the page went may not have arrived.
        { words, was, isBack: true, ...(refused ? { refused } : {}) },
});
export const useEdit = edits.useDraft;
export const editNow = edits.now;
export function keepEdit(of: string, edit: Edit) {
  edits.keep(of, edit);
  guard();
}
export function dropEdit(of: string, edit: Edit | undefined) {
  edits.drop(of, edit);
  guard();
}
/** A record has another ID: what is written on its page goes along. Its new ID
 * itself is on its way already, and stays with the save. */
export function moveEdits(from: string, to: string) {
  const before = editOf(from, "");
  for (const of of edits.names())
    if (of.startsWith(before) && of !== editOf(from, "id"))
      edits.move(of, editOf(to, of.slice(before.length)));
}
/** Lets go of what was left behind and is what stands there now: it was kept
 * after all. What one is writing stays, whatever stands there. */
export function dropIfKept(of: string, isKept: (words: string) => boolean) {
  const edit = edits.now(of);
  if ((edit?.isBack || edit?.refused) && isKept(edit.words)) dropEdit(of, edit);
}
/** Opens a field, from wherever it is asked for: with what was begun or refused
 * there, against what stood there then, or else with what stands there. */
export function beginEdit(of: string, stands: string) {
  const now = edits.now(of),
    isBegun = now && !now.isSent && (!!now.refused || now.words !== now.was);
  const { words, was } = isBegun ? now : { words: stands, was: stands };
  keepEdit(of, { words, was, isAsked: true });
}

const underWay = new Set<Promise<unknown>>();
/** Counts as unsaved until it is known what became of it. */
export function holdUntilKnown(saving: Promise<unknown>) {
  void countSaving(saving);
  underWay.add(saving);
  guard();
  const end = () => {
    underWay.delete(saving);
    guard();
  };
  void saving.then(end, end);
}
export const untilKnown = () => Promise.allSettled(underWay);
/** The browser asks before the page goes with something that is not known to be
 * kept. */
const warn = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = "";
};
function guard() {
  const isUnsaved =
    underWay.size > 0 ||
    edits
      .all()
      .some(
        ({ words, was, isSent, refused }) =>
          isSent || refused || words.trim() !== was,
      );
  if (isUnsaved) window.addEventListener("beforeunload", warn);
  else window.removeEventListener("beforeunload", warn);
}
// What came back with the page is not kept yet either.
guard();
