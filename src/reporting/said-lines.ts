// SPDX-License-Identifier: MIT
/** What agents wrote of their work (architecture/report-said.ts) as it is
 * read: their words, and beside each thing they name what stands behind it. */
import type { Held } from "../architecture/report-held.js";
import type {
  LineKind,
  Named,
  NotFitting,
  SaidHead,
  SaidLine,
  SaidReport,
  SaidSince,
} from "../architecture/report-said.js";
import { moment } from "../shared/said-time.js";

/** How a thing stands, after its name. */
export function heldWords({ state, status, by }: Held): string {
  switch (state) {
    case "built":
      return "built";
    case "code-changed":
      return "built, its code changed since";
    case "not-built":
      return "not built, as far as the plan can tell";
    case "code-gone":
      return "its code is gone or cannot be checked";
    case "not-known":
      return "not known: the code has not been read";
    case "status":
      return status ?? "";
    case "answered":
      return by ? `answered by ${by}` : "answered";
    case "not-answered":
      return "still waits for an answer";
    case "resolved":
      return `resolved by ${by}`;
    case "claimed":
      return `${by} says it is resolved, nobody has agreed`;
    case "open":
      return "still open";
    case "there":
      return "is there";
    case "absent":
      return "neither in this plan nor a file here";
  }
}
const isGood = ({ state }: Held) =>
  ["built", "code-changed", "there", "answered", "resolved"].includes(state);
/** What a line of work not done yet need not say: that it is so. */
const isExpected = ({ state }: Held) =>
  ["not-built", "there", "not-answered", "open"].includes(state);

/** It was there where that was written, and is not here. */
const isElsewhere = (one: Named, worktree: string | undefined) =>
  worktree !== undefined && !!one.was && isGood(one.was) && !isGood(one);
function namedWords(one: Named, kind: LineKind): string {
  const { name, was } = one;
  if (was && isGood(was) && !isGood(one))
    return `${name} ${heldWords(one)} (${heldWords(was)} when this was written)`;
  if (kind !== "done" && isExpected(one)) return name;
  if (was && isGood(one) && !isGood(was))
    return `${name} ${heldWords(one)}${one.by ? "," : ""} since`;
  return `${name} ${heldWords(one)}`;
}
const headings: Record<LineKind, string> = {
  done: "Done",
  inWork: "In work",
  stuck: "Stuck",
  next: "Next",
};
function lineLines(
  { words, about }: SaidLine,
  kind: LineKind,
  worktree: string | undefined,
): string[] {
  const elsewhere = about.filter((one) => isElsewhere(one, worktree)),
    named = about
      .filter((one) => !elsewhere.includes(one))
      .map((one) => namedWords(one, kind));
  if (elsewhere.length)
    named.push(
      `${elsewhere.map(({ name, was }) => `${name} ${was!.state === "there" ? "there" : heldWords(was!)}`).join(", ")} in worktree ${worktree} then, not here yet`,
    );
  if (!named.length && kind === "done")
    named.push("names nothing that can be looked up");
  return [
    `  ${words}`,
    ...(named.length ? [`      ${named.join(" · ")}`] : []),
  ];
}
/** Its lines, each kind under a heading that says whose words they are. */
export const saidSections = (said: SaidReport): string[] => [
  ...(["done", "inWork", "stuck", "next"] as const).flatMap((kind) =>
    said[kind].length
      ? [
          "",
          `${headings[kind]}, says ${said.by.name}`,
          ...said[kind].flatMap((line) => lineLines(line, kind, said.worktree)),
        ]
      : [],
  ),
  ...(said.staleFiles?.length
    ? [
        "",
        `${said.staleFiles[0]}${said.staleFiles.length > 1 ? " and others" : ""} changed since the code was read, so what stands beside the lines may be out of date.`,
      ]
    : []),
];
const whose = ({ by, at, worktree, report }: SaidHead, now: Date) =>
  `${by.name}, ${moment(at, now)}${worktree === undefined ? "" : `, in worktree ${worktree}`} (${report})`;
/** The sentence, and whose it is. */
export const saidHead = (said: SaidHead, now: Date): string[] => [
  `“${said.sentence}”`,
  `  ${whose(said, now)}`,
];
/** In a list: one to a line. */
export const saidRow = (said: SaidHead, now: Date): string =>
  `  ${said.report}  ${said.by.name}, ${moment(said.at, now)}: “${said.sentence}”`;
export const otherReports = (
  { others, othersTotal }: SaidSince,
  now: Date,
): string[] =>
  others.length
    ? [
        "",
        "Written before that, since then",
        ...others.map((one) => saidRow(one, now)),
        ...(othersTotal > others.length
          ? [`  and ${othersTotal - others.length} more: pymtheg report list`]
          : []),
      ]
    : [];

/** What does not fit, for whoever wrote it. */
export const notFitting = (all: readonly NotFitting[]) =>
  all.map(({ line, name, held }) => ({
    line,
    about: name,
    says:
      held.state === "not-built"
        ? `${heldWords(held)}: no code is linked to it`
        : heldWords(held),
  }));
/** What to do then. It is read before anybody else reads the report. */
export function whatNow(all: readonly NotFitting[], again: string): string {
  const has = (state: Held["state"]) =>
    all.some((one) => one.held.state === state);
  return [
    "Nothing was kept.",
    ...(has("not-built")
      ? [
          "If it is there, link its code (plan_versions, action plan, items with code) and send the report again. If it is not finished, move the line to inWork.",
        ]
      : []),
    ...(has("absent")
      ? ["What is not found is misnamed, or was never planned."]
      : []),
    ...(has("open") || has("not-answered")
      ? [
          "What still waits is not done: answer or resolve it, or name it under stuck.",
        ]
      : []),
    ...(has("status")
      ? ["A decision is done once a person has accepted it."]
      : []),
    ...(has("code-gone")
      ? ["Where the code is gone, link what took its place."]
      : []),
    `Your words are not what is compared: other words change nothing. If all of it is right as it is, send it again with ${again}; the person then sees both.`,
  ].join(" ");
}
