// SPDX-License-Identifier: MIT
/** How a project stands, in two short sentences: `pymtheg report` begins with
 * them, and Home says the same. */
/** `1 record`, `2,000 records`. */
export const many = (n: number, one: string, more: string): string =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;

/** A version as a sentence begins with it: its title, else "Version 1" for one
 * that is called v1. */
export const versionName = ({ id, title }: { id: string; title: string }) =>
  title || id.replace(/^v(?=\d[\d.]*$)/i, "Version ");

/** How the project stands, as plain facts. What is not fully known is never
 * said as if it were. */
export interface Standing {
  /** The open version, else the last one; none before the first. */
  version?: {
    name: string;
    isOpen: boolean;
    total: number;
    done: number;
    /** What is built is judged by the code: that was never read, or has
     * changed since. */
    code?: "not-read" | "stale";
  };
  /** What waits for whoever is told: questions, and what was said of the
   * project. Nothing where that is not known. */
  waits?: {
    questions: number;
    feedback: number;
    /** Feedback or a worktree cannot be read: more may wait for them. */
    isPartly?: boolean;
  };
  /** How many records wait for their answers, those behind them too; the group
   * where all of them are in one. */
  held?: { group?: string; records: number; answers: number };
}
/** The project in two short sentences: how far it is, and what waits for
 * whoever is told, the most important first. */
export function sentencesOf({ version, waits, held }: Standing): string[] {
  const said: string[] = [];
  if (!version) said.push("No version is open.");
  else {
    const { name, isOpen, total, done, code } = version,
      isStale = code === "stale",
      has = isStale ? "had" : "has",
      then = isStale ? " when its code was last read" : "";
    said.push(
      !isOpen
        ? `${name} is finished.`
        : !total
          ? `${name} has no records yet.`
          : code === "not-read"
            ? `${name} has ${many(total, "record", "records")}; what is built is not known.`
            : done === total
              ? `${name} ${isStale ? "was" : "is"} done${then}.`
              : done === 0
                ? `${name} ${has} ${many(total, "record", "records")} to build${then}.`
                : `${name} ${has} ${done.toLocaleString("en")} of its ${total.toLocaleString("en")} records done${then}.`,
    );
  }
  if (!waits) return said;
  const { questions, feedback, isPartly } = waits;
  if (held)
    said.push(
      `${capital(few(held.records, "record", "records"))}${held.group ? ` in ${held.group}` : ""} ${held.records === 1 ? "waits" : "wait"} for ${few(held.answers, "answer", "answers")} from you.`,
    );
  else if (questions)
    said.push(
      `${capital(few(questions, "question waits", "questions wait"))} for you.`,
    );
  else if (feedback)
    said.push(
      `${capital(few(feedback, "piece of feedback waits", "pieces of feedback wait"))} for you.`,
    );
  else if (isPartly) said.push("Something that may be for you cannot be read.");
  else said.push("Nothing waits for you.");
  return said;
}
const words =
  "no one two three four five six seven eight nine ten eleven twelve".split(
    " ",
  );
/** A small number as a word. */
export const few = (n: number, one: string, more: string) =>
  `${words[n] ?? n.toLocaleString("en")} ${n === 1 ? one : more}`;
/** `a record`, `an interface`. */
export const withArticle = (word: string) =>
  `${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
export const capital = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
