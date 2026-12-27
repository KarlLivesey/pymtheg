// SPDX-License-Identifier: MIT
/** How the list of what waits for whom is printed, for `questions` and for
 * `feedback` alone. */
import type {
  AboutNow,
  Became,
  FeedbackRow,
} from "../architecture/feedback-read.js";
import type {
  QuestionList,
  QuestionRow,
} from "../architecture/questions-list.js";
import { doing, resolvedWords, spoken, target } from "./speaking.js";

type Row = QuestionRow | FeedbackRow;
export const records = (count: number) =>
  `${count} record${count === 1 ? "" : "s"}`;
export const drafts = (count: number) =>
  `${count} draft${count === 1 ? "" : "s"}`;

const unreadLines = (unread: readonly string[] = []) =>
  unread.map(
    (folder) =>
      `Cannot read the worktree ${folder} from here: its questions come only through Git.`,
  );
const damagedLines = (folders: readonly string[] = []) =>
  folders
    .slice(0, 5)
    .map(
      (folder) => `.pymtheg/design/talk/${folder}/start.json cannot be read`,
    );

function questionLines(row: QuestionRow): string[] {
  const { question, title, pick, holdsUp, answer, answeredBy, became } = row;
  const facts = [
    ...(row.askedIn ? [`asked in ${row.askedIn}`] : []),
    ...(row.waitsFor && !row.waitsForYou
      ? [`waits for ${target(row.waitsFor)}`]
      : []),
    ...(holdsUp ? [`holds up ${records(holdsUp)}`] : []),
    ...(row.stands === "waits" && row.askedBy ? [`${row.askedBy} asks`] : []),
    ...(pick
      ? [`${pick.by || "whoever asked"} would take: ${pick.title}`]
      : []),
    ...(answer !== undefined
      ? [
          `${answeredBy ? `${answeredBy}${row.agreedWith ? ` agreed with ${row.agreedWith}` : ""}: ` : ""}${answer}`,
        ]
      : []),
    ...(row.before ? [`before: ${row.before.title} (${row.before.by})`] : []),
    ...resolvedWords(row.resolved),
    ...(row.draftForYou ? ["a draft for you, only here"] : []),
    ...Object.entries(became ?? {}).map(
      ([state, count]) => `${count} ${state}`,
    ),
  ];
  return [
    `  ${question}  ${title}`,
    ...(facts.length ? [`      ${facts.join(" · ")}`] : []),
  ];
}

export const becameWords = ({ record, title, state }: Became) =>
  `became ${record}${title === undefined ? ", which this plan does not have" : ` ${title}, ${state}`}`;
/** Where that is now, in one line. */
export const placeWords = (one: AboutNow): string => {
  if ("isUnknown" in one) return `something this release does not know`;
  if (one.of === "record")
    return `${one.id}${one.title === undefined ? ", which this plan does not have" : ` ${one.title}`}`;
  const { path, line, wasLine, isGone } = one;
  if (isGone) return `${path}, which is gone`;
  if (wasLine === undefined) return path;
  return line === undefined
    ? `${path} (line ${wasLine} then)`
    : `${path}:${line}${line === wasLine ? "" : ` (line ${wasLine} then)`}`;
};
const firstLine = (words: string) => {
  const [line = ""] = words.split("\n");
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
};
function feedbackLines({
  question,
  title,
  last,
  waitsFor,
  ...row
}: FeedbackRow) {
  const { waitsForYou, resolved, became, about, by } = row;
  const facts = [
    last
      ? `${spoken(last.by)}${doing[last.does ?? ""] ?? ""}${last.words ? `: “${firstLine(last.words)}”` : ""}`
      : `${spoken(by)} said so`,
    ...(waitsFor !== undefined && !waitsForYou
      ? [`waits for ${target(waitsFor)}`]
      : []),
    ...(resolved && !last?.does ? resolvedWords(resolved) : []),
    ...(became ? [becameWords(became)] : []),
    ...about.slice(0, 3).map(placeWords),
    ...(row.photos
      ? [`${row.photos} photo${row.photos === 1 ? "" : "s"}`]
      : []),
  ];
  return [`  ${question}  ${title}`, `      ${facts.join(" · ")}`];
}
const rowLines = (row: Row) =>
  row.kind === "feedback" ? feedbackLines(row) : questionLines(row);

/** `nothing`: what to say where there is none. */
export function listLines(
  list: QuestionList,
  again: (more: { offset: string }) => string,
  nothing: string,
): string[] {
  const { waitsForYou, waitsForOthers, answered, resolved, setAside, items } =
    list;
  if (!waitsForYou && !waitsForOthers && !answered && !resolved && !setAside)
    return [
      nothing,
      ...damagedLines(list.unreadable),
      ...unreadLines(list.unread),
    ];
  const parts: [string, Row[]][] = [
    [`${waitsForYou} for you`, items.filter((one) => one.waitsForYou)],
    [
      `${waitsForOthers} for others`,
      items.filter((one) => one.stands === "waits" && !one.waitsForYou),
    ],
    [`${answered} answered`, items.filter((one) => one.stands === "answered")],
    [`${resolved} resolved`, items.filter((one) => one.stands === "resolved")],
    [
      `${setAside} set aside`,
      items.filter((one) => one.stands === "set-aside"),
    ],
  ];
  return [
    ...parts.flatMap(([heading, rows], index) =>
      rows.length || index === 0 ? [heading, ...rows.flatMap(rowLines)] : [],
    ),
    ...damagedLines(list.unreadable),
    ...unreadLines(list.unread),
    ...(list.draftsOnlyIn ?? []).map(
      ({ worktree, drafts: count }) =>
        `${drafts(count)} only in worktree ${worktree}: gone with it when it is removed.`,
    ),
    ...(list.photosOnlyIn ?? []).map(
      ({ worktree, photos }) =>
        `${photos} photo${photos === 1 ? "" : "s"} only in worktree ${worktree}: gone with it when it is removed.`,
    ),
    ...(list.nextOffset === null
      ? []
      : [`More: ${again({ offset: String(list.nextOffset) })}`]),
  ];
}
