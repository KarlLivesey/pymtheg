// SPDX-License-Identifier: MIT
/** A sentence in parts, for whoever shows it or answers with it. */
export interface SentencePart {
  /** `name`: a name, and in a step a value too; `value`: one that has no more
   * weight than the words; `code`: as it is written; `open`: what is still to
   * decide. */
  kind: "word" | "name" | "value" | "code" | "open";
  text: string;
}
export type Sentence = SentencePart[];
/** A line in its parts, for who sets them in columns: "submit", "when phase
 * is 0", "phase becomes 1". */
export interface LineParts {
  name: Sentence;
  when: Sentence;
  what: Sentence;
}
export const isLine = (said: Sentence | LineParts): said is LineParts =>
  !Array.isArray(said);
/** The same as one sentence. */
export function asSentence(said: Sentence | LineParts): Sentence {
  if (!isLine(said)) return said;
  const { name, when, what } = said;
  return [
    ...name,
    ...(name.length && when.length
      ? [{ kind: "word", text: ", " } as const]
      : []),
    ...when,
    ...(name.length || when.length
      ? [{ kind: "word", text: ": " } as const]
      : []),
    ...what,
  ];
}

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
