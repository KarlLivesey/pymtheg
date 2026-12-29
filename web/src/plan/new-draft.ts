// SPDX-License-Identifier: MIT
// The new records that are being written, each until it is added or its words
// are taken out: the one in the line, and those begun before it.
import type { PlanItem } from "../../../src/architecture/schema";
import { draftsIn } from "../drafts";
import { asAnother, leftOf, type SentDraft } from "./sent-draft";

export interface NewDraft extends SentDraft {
  kind: PlanItem["kind"];
  /** The group it goes to; without one, that of the record beside it. */
  group?: string | undefined;
  /** It goes into the open version. */
  isPlanned: boolean;
  /** What it is part of. */
  parent?: { id: string; name: string } | undefined;
  /** What it proposes to change, which stays as it was in that revision. */
  changes?:
    | { id: string; name: string; owner: string; revision: string }
    | undefined;
  /** Asked for as this kind, before it has words. */
  isAsked?: boolean | undefined;
  /** The record that was open as it was written. */
  beside?: string | undefined;
  /** It was behind another one: it goes on where it was begun. */
  isBack?: boolean | undefined;
  /** Begun before this one and not added. */
  others?: readonly NewDraft[];
}
const drafts = draftsIn<NewDraft>("new-record", {
  isGone: ({ words, isAsked, parent, changes, others }) =>
    !words && !isAsked && !parent && !changes && !others?.length,
  // Without a key it is of a Studio before there were keys.
  asLeft: (draft) =>
    draft.words || draft.others?.length
      ? { ...draft, key: draft.key ?? crypto.randomUUID() }
      : undefined,
});
const of = "";
export const useNewDraft = () => drafts.useDraft(of);
export const keepNewDraft = (draft: NewDraft) => drafts.keep(of, draft);

/** Puts words in the line. What stood there is kept behind them. */
export function beginNewDraft(
  words: string,
  kind: PlanItem["kind"],
  belongs: Pick<NewDraft, "parent" | "changes"> = {},
) {
  const { others = [], ...now } = drafts.now(of) ?? { words: "" };
  const { parent, changes } = "key" in now ? now : {};
  if (
    now.words.trim() === words.trim() &&
    parent?.id === belongs.parent?.id &&
    changes?.id === belongs.changes?.id &&
    // The same again, or nothing at all.
    (words || parent)
  )
    return;
  keepNewDraft({
    words,
    kind,
    ...belongs,
    isAsked: !words,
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
  keepNewDraft({ ...next, isBack: true, others: [...rest, ...last] });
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
  if (next) keepNewDraft({ ...next, isBack: true, others: rest });
  else drafts.drop(of, draft);
}
/** The line is closed: without words nothing was begun. */
export function leaveNewDraft() {
  const draft = drafts.now(of);
  if (draft && !draft.words.trim()) endNewDraft(draft.key);
}
/** What was sent as `title` with this key is settled. Words that are others by
 * now are of another record: they stay, with a key of their own. True where
 * they do. */
export function settleNewDraft(key: string, title: string): boolean {
  const draft = drafts.now(of);
  const left = draft?.key === key && leftOf(draft, title);
  if (left) keepNewDraft(left);
  else endNewDraft(key);
  return !!left;
}
/** What was sent was refused: nothing is open about it. */
export function refusedNewDraft(key: string) {
  const draft = drafts.now(of);
  if (draft?.key === key) keepNewDraft({ ...draft, wasSent: undefined });
}
/** It is sent as another record from now on. */
export function renewNewDraft(key: string) {
  const draft = drafts.now(of);
  if (draft?.key === key) keepNewDraft(asAnother(draft));
}

/** What one adds in a line, as one would say it; of the others the form
 * knows more. */
export const newKinds: readonly (readonly [PlanItem["kind"], string])[] = [
  ["requirement", "Something to build"],
  ["decision", "A decision"],
  ["risk", "A risk"],
  ["component", "A part of the system"],
  ["module", "A module"],
  ["function", "A function"],
  ["test", "A test"],
];
