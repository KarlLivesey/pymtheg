// SPDX-License-Identifier: MIT
// The new records that are being written, each until it is added or its words
// are taken out: the one in the line, and those begun before it.
import type { PlanItem } from "../../../src/architecture/schema";
import { draftsIn } from "../drafts";

export interface NewDraft {
  /** What it is called. */
  words: string;
  kind: PlanItem["kind"];
  /** The group it goes to; without one, that of the record beside it. */
  group?: string | undefined;
  /** It goes into the open version. */
  isPlanned: boolean;
  /** Its own, for the server to add it once however often it is sent. */
  key: string;
  /** It was sent, and no answer said yet what became of it. */
  wasSent?: boolean | undefined;
  /** Begun before this one and not added. */
  others?: readonly NewDraft[];
}
const drafts = draftsIn<NewDraft>("new-record", {
  isGone: ({ words, others }) => !words && !others?.length,
  // Without a key it is of a Studio before there were keys.
  asLeft: (draft) => ({ ...draft, key: draft.key ?? crypto.randomUUID() }),
});
const of = "";
export const useNewDraft = () => drafts.useDraft(of);
export const keepNewDraft = (draft: NewDraft) => drafts.keep(of, draft);

/** Puts words in the line. What stood there is kept behind them. */
export function beginNewDraft(words: string, kind: PlanItem["kind"]) {
  const { others = [], ...now } = drafts.now(of) ?? { words: "" };
  if (now.words.trim() === words.trim()) return;
  keepNewDraft({
    words,
    kind,
    isPlanned: true,
    key: crypto.randomUUID(),
    others: "key" in now && now.words ? [now, ...others] : others,
  });
}
/** Puts the next of those begun before in the line, this one behind them. */
export function turnNewDrafts() {
  const { others = [], ...now } = drafts.now(of) ?? {};
  const [next, ...rest] = others;
  if (!next) return;
  const last = "words" in now && now.words ? [now] : [];
  keepNewDraft({ ...next, others: [...rest, ...last] });
}
/** Takes the one with this key out of the line; what was begun before it comes
 * back. */
export function endNewDraft(key: string) {
  const draft = drafts.now(of);
  if (draft?.key !== key) {
    if (draft?.others?.some((one) => one.key === key))
      keepNewDraft({
        ...draft,
        others: draft.others.filter((one) => one.key !== key),
      });
    return;
  }
  const [next, ...rest] = draft.others ?? [];
  if (next) keepNewDraft({ ...next, others: rest });
  else drafts.drop(of, draft);
}
/** What was sent as `title` with this key is settled. Words that are others by
 * now are of another record: they stay, with a key of their own. True where
 * they do. */
export function settleNewDraft(key: string, title: string): boolean {
  const draft = drafts.now(of);
  if (draft?.key !== key || draft.words.trim() === title) {
    endNewDraft(key);
    return false;
  }
  keepNewDraft({ ...draft, wasSent: undefined, key: crypto.randomUUID() });
  return true;
}
/** What was sent was refused: nothing is open about it. */
export function refusedNewDraft(key: string) {
  const draft = drafts.now(of);
  if (draft?.key === key) keepNewDraft({ ...draft, wasSent: undefined });
}
/** It is sent as another record from now on. */
export function renewNewDraft(key: string) {
  const draft = drafts.now(of);
  if (draft?.key !== key) return;
  keepNewDraft({ ...draft, wasSent: undefined, key: crypto.randomUUID() });
}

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
