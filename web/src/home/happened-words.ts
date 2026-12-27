// SPDX-License-Identifier: MIT
// What happened, in numbers and in words, from what was counted.
import type { Happened } from "../../../src/architecture/happened";
import { dayName } from "./moment";
import type { Period } from "./periods";

export const kinds = ["built", "changes", "answered"] as const;
export type Kind = (typeof kinds)[number];
export interface Count {
  kind: Kind;
  /** In the period, and in the time before it, where that is known. */
  now: number;
  before: number | undefined;
  /** Each day's; none where it is not known. */
  days: (number | undefined)[];
  name: string;
  /** From when it is known at all, where that is within the time. */
  knownFrom: string | undefined;
  /** Within the period: there can be more than is counted. */
  isPart: boolean;
}

const many = (n: number, one: string, more: string) =>
  `${n.toLocaleString("en")} ${n === 1 ? one : more}`;
const sum = (counts: readonly number[]) => counts.reduce((a, b) => a + b, 0);

/** What is known of each; what is not known is not among them. */
export function countsOf(found: Happened, period: Period): Count[] {
  const count = (
    kind: Kind,
    counts: number[],
    name: (n: number) => string,
    knownFrom?: string,
  ): Count => {
    const from = period.before ? 1 : 0,
      now = sum(counts.slice(from));
    const days = counts.slice(from).map((n, i) => {
      const ends = period.bounds[from + i + 1];
      return knownFrom && ends && ends <= knownFrom ? undefined : n;
    });
    return {
      kind,
      now,
      days,
      name: name(now),
      before: period.before && !knownFrom ? counts[0] : undefined,
      knownFrom,
      isPart: !!knownFrom && knownFrom > period.bounds[from]!,
    };
  };
  const { built, changes, answered } = found;
  return [
    ...("counts" in built
      ? [
          count("built", built.counts, (n) =>
            n === 1 ? "record got its code" : "records got their code",
          ),
        ]
      : []),
    ...("counts" in changes
      ? [
          count(
            "changes",
            changes.counts,
            (n) => `${n === 1 ? "change" : "changes"} to ${changes.branch}`,
            changes.knownFrom,
          ),
        ]
      : []),
    count("answered", answered.counts, (n) =>
      n === 1 ? "question answered" : "questions answered",
    ),
  ];
}

export const beforeWords = (
  { before, knownFrom }: Count,
  period: Period,
): string =>
  knownFrom
    ? `known since ${dayName(new Date(knownFrom), new Date())}`
    : before === undefined
      ? ""
      : `${before.toLocaleString("en")} ${period.before}`;

/** A version as a sentence begins with it: its title, else "Version 1" for one
 * that is called v1. */
export const versionName = ({ id, title }: { id: string; title: string }) =>
  title || id.replace(/^v(?=\d[\d.]*$)/i, "Version ");

/** How the project stands, as plain facts. */
export interface Standing {
  /** The open version, else the last one; none before the first. */
  version?: { name: string; isOpen: boolean; total: number; done: number };
  /** What waits for whoever is told: questions, and what was said of the
   * project. Nothing where that is not known. */
  waits?: { questions: number; feedback: number };
  /** The records that cannot be built before their answers, and the group all
   * of them are in. */
  held?: { group?: string; records: number; answers: number };
}
/** The project in two short sentences: how far it is, and what waits for
 * whoever is told, the most important first. */
export function sentencesOf({ version, waits, held }: Standing): string[] {
  const said: string[] = [];
  if (!version) said.push("No version is open.");
  else {
    const { name, isOpen, total, done } = version;
    said.push(
      !isOpen
        ? `${name} is finished.`
        : !total
          ? `${name} has no records yet.`
          : done === total
            ? `${name} is done.`
            : done === 0
              ? `${name} has ${many(total, "record", "records")} to build.`
              : `${name} has ${done.toLocaleString("en")} of its ${total.toLocaleString("en")} records done.`,
    );
  }
  if (!waits) return said;
  const { questions, feedback } = waits;
  if (held)
    said.push(
      `${capital(few(held.records, "record", "records"))} ${held.group ? `in ${held.group} ` : ""}${held.records === 1 ? "waits" : "wait"} for ${few(held.answers, "answer", "answers")} from you.`,
    );
  else if (questions)
    said.push(
      `${capital(few(questions, "question waits", "questions wait"))} for you.`,
    );
  else if (feedback)
    said.push(
      `${capital(few(feedback, "piece of feedback waits", "pieces of feedback wait"))} for you.`,
    );
  else said.push("Nothing waits for you.");
  return said;
}
const words =
  "no one two three four five six seven eight nine ten eleven twelve".split(
    " ",
  );
/** A small number as a word. */
const few = (n: number, one: string, more: string) =>
  `${words[n] ?? n.toLocaleString("en")} ${n === 1 ? one : more}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
