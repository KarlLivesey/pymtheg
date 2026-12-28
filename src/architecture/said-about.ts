// SPDX-License-Identifier: MIT
/** What was said about one record, or in one file, for its own page: of each
 * the title, who spoke last and when, whose turn it is, and in a file its
 * place. The rest is in the thread. */
import type { CodeLinkOptions } from "./code-links-types.js";
import {
  allFeedback,
  feedbackRow,
  filesNow,
  type AboutNow,
  type Feedback,
  type FeedbackRow,
} from "./feedback-read.js";
import type { Message } from "./question-talk.js";
import { isYours, reading, type Reading, type You } from "./questions-read.js";

/** A whole record, a file with its lines, or all files that a record is linked
 * to. */
export type SaidOf = { record: string } | { file: string } | { links: string };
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

/** The records it is about, by the IDs they have now. */
export const recordsOf = (now: Reading, { start }: Feedback): string[] =>
  (start.about ?? []).flatMap((place) =>
    place.of === "record" && typeof place.id === "string"
      ? now.idsNow(place.id)
      : [],
  );
const inFiles = ({ start }: Feedback, files: readonly string[]) =>
  (start.about ?? []).filter(
    ({ of, path }) =>
      of === "file" && typeof path === "string" && files.includes(path),
  );
const filesOf = (now: Reading, of: SaidOf) =>
  "file" in of
    ? [of.file]
    : "links" in of
      ? (now.code?.linksOf(of.links) ?? []).map(({ path }) => path)
      : [];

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
      files = filesOf(now, of),
      all = allFeedback(now.root).filter((one) =>
        "record" in of
          ? recordsOf(now, one).includes(of.record)
          : inFiles(one, files).length > 0,
      ),
      open = all.filter(({ waitsFor }) => waitsFor !== null),
      over = all.filter(({ waitsFor }) => waitsFor === null);
    const isMine = ({ waitsFor, speaker }: Feedback) =>
      isYours(waitsFor!, speaker, you);
    open.sort(
      (a, b) => +isMine(b) - +isMine(a) || (a.start.at < b.start.at ? -1 : 1),
    );
    over.sort((a, b) => (a.last.at < b.last.at ? 1 : -1));
    // Its places are looked up for the files that are asked for, and no other.
    const shown = [...open, ...(input.withResolved ? over : [])]
        .slice(0, limit)
        .map((one) => ({
          ...one,
          start: { ...one.start, about: inFiles(one, files) },
        })),
      fileAt = filesNow(now, shown);
    return {
      open: open.length,
      resolved: over.length,
      items: shown.map((one) => rowOf(feedbackRow(now, one, you, fileAt))),
    };
  });

function rowOf(row: FeedbackRow): SaidRow {
  const { question, title, by, at, last } = row,
    places = row.about as FilePlace[];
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
    ...(places.length
      ? {
          places: places.map(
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
