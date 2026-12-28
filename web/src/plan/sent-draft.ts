// SPDX-License-Identifier: MIT
// A record that is written in one line and sent with a key of its own, so that
// the server adds it once however often it is sent. The line of the plan and
// the one beside the code follow the same rules for it.

export interface SentDraft {
  /** What it is called. */
  words: string;
  /** Its own, for the server to add it once however often it is sent. */
  key: string;
  /** It was sent, and no answer said yet what became of it. */
  wasSent?: boolean | undefined;
}

/** It is sent as another record from now on. */
export const asAnother = <Draft extends SentDraft>(draft: Draft): Draft => ({
  ...draft,
  wasSent: undefined,
  key: crypto.randomUUID(),
});

/** What stays of a draft once what was sent with its key was added as `title`:
 * nothing, or words that are others by now. Those are of another record. */
export const leftOf = <Draft extends SentDraft>(
  draft: Draft,
  title: string,
): Draft | undefined =>
  draft.words.trim() === title ? undefined : asAnother(draft);

/** Said where such words stay. */
export const wasAddedAlready = (title: string, id: string) =>
  `“${title}” was added already, as ${id}. Enter adds this one, too.`;
