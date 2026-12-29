// SPDX-License-Identifier: MIT
/** A sentence in parts, for whoever shows it or answers with it. */
export interface SentencePart {
  /** `name`: a name or a value; `code`: as it is written; `open`: what is
   * still to decide. */
  kind: "word" | "name" | "code" | "open";
  text: string;
}
export type Sentence = SentencePart[];

export const sentenceText = (parts: Sentence) =>
  parts
    .map(({ kind, text }) =>
      kind === "open" ? `(still to decide: ${text})` : text,
    )
    .join("");

const isSentence = (value: unknown): value is Sentence =>
  Array.isArray(value) &&
  value.every(
    (part: unknown) =>
      !!part &&
      typeof part === "object" &&
      "kind" in part &&
      typeof part.kind === "string" &&
      "text" in part &&
      typeof part.text === "string",
  );
/** What a stored report has for a step; those up to 0.9.38 have nothing. */
export function saidAt(
  { says }: Readonly<Record<string, unknown>>,
  index: number,
): Sentence | undefined {
  const one: unknown = Array.isArray(says) ? says[index] : undefined;
  return isSentence(one) ? one : undefined;
}
