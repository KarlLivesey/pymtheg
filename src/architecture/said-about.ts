// SPDX-License-Identifier: MIT
/** What was said about one record, or in one file, for its own page: of each
 * the title, who spoke last and when, whose turn it is, and in a file its
 * place. The rest is in the thread. */
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  aboutNow,
  allFeedback,
  feedbackRow,
  type AboutNow,
  type Feedback,
  type FeedbackRow,
} from "./feedback-read.js";
import { bare } from "./plan-records-read.js";
import type { Message } from "./question-talk.js";
import { isYours, reading, type Reading, type You } from "./questions-read.js";

/** A whole record, or files with their lines. */
export type SaidOf = { record: string } | { files: readonly string[] };
type FilePlace = Extract<AboutNow, { of: "file" }>;
export type SaidRow = Pick<
  FeedbackRow,
  | "question"
  | "title"
  | "by"
  | "at"
  | "waitsFor"
  | "waitsForYou"
  | "resolved"
  | "became"
> & {
  last?: Pick<Message, "by" | "at" | "does">;
  /** In files: where its lines are now, one for each it is about. Without a
   * line it is of the whole file. */
  places?: Omit<FilePlace, "of" | "lines">[];
};
export interface SaidAbout {
  /** Those that nobody has resolved, and those that are. */
  open: number;
  resolved: number;
  /** The open ones: first what waits for whoever looks, then the oldest; then
   * the resolved ones, the latest first, where they were asked for. */
  items: SaidRow[];
}

export const recordsOf = ({ start }: Feedback): string[] =>
  (start.about ?? []).flatMap((place) =>
    place.of === "record" && typeof place.id === "string"
      ? [bare(place.id)]
      : [],
  );
const inFiles = ({ start }: Feedback, files: readonly string[]) =>
  (start.about ?? []).filter(
    ({ of, path }) =>
      of === "file" && typeof path === "string" && files.includes(path),
  );
const isOf = (one: Feedback, of: SaidOf) =>
  "record" in of
    ? recordsOf(one).includes(of.record)
    : inFiles(one, of.files).length > 0;

export const saidAbout = (
  input: CodeLinkOptions & {
    you: You;
    of: SaidOf;
    limit: number;
    withResolved?: boolean;
  },
): Promise<SaidAbout> =>
  reading(input, (now) => {
    const { you, of, limit } = input,
      all = allFeedback(now.root).filter((one) => isOf(one, of)),
      open = all.filter(({ waitsFor }) => waitsFor !== null),
      over = all.filter(({ waitsFor }) => waitsFor === null);
    const isMine = ({ waitsFor, speaker }: Feedback) =>
      isYours(waitsFor!, speaker, you);
    open.sort(
      (a, b) => +isMine(b) - +isMine(a) || (a.start.at < b.start.at ? -1 : 1),
    );
    over.sort((a, b) => (a.last.at < b.last.at ? 1 : -1));
    return {
      open: open.length,
      resolved: over.length,
      items: [...open, ...(input.withResolved ? over : [])]
        .slice(0, limit)
        .map((one) => rowOf(now, one, you, of)),
    };
  });

function rowOf(now: Reading, one: Feedback, you: You, of: SaidOf): SaidRow {
  // Its places are looked up for the files that are asked for, and no other.
  const about = "files" in of ? inFiles(one, of.files) : [];
  const { question, title, by, at, last, ...row } = feedbackRow(
    now,
    { ...one, start: { ...one.start, about } },
    you,
  );
  return {
    question,
    title,
    by,
    at,
    ...(row.waitsFor === undefined ? {} : { waitsFor: row.waitsFor }),
    ...(row.waitsForYou ? { waitsForYou: true as const } : {}),
    ...(row.resolved ? { resolved: row.resolved } : {}),
    ...(row.became ? { became: row.became } : {}),
    ...(last
      ? {
          last: {
            by: last.by,
            at: last.at,
            ...(last.does ? { does: last.does } : {}),
          },
        }
      : {}),
    ...(about.length
      ? {
          places: (aboutNow(now, about) as FilePlace[]).map(
            ({ path, wasLine, text, line, nowAt, isCut, isGone }) => ({
              path,
              ...(wasLine === undefined ? {} : { wasLine }),
              ...(text === undefined ? {} : { text }),
              ...(line === undefined ? {} : { line }),
              ...(nowAt ? { nowAt } : {}),
              ...(isCut ? { isCut } : {}),
              ...(isGone ? { isGone } : {}),
            }),
          ),
        }
      : {}),
  };
}
