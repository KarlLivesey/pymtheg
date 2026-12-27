// SPDX-License-Identifier: MIT
/** A project's report (architecture/report.ts) as it is read in a terminal and
 * passed on by an agent: the same words for both. */
import type {
  Counted,
  ProjectReport,
  Shown,
  Stuck,
  Waits,
} from "../architecture/report.js";
import { otherReports, saidHead, saidSections } from "./said-lines.js";
import { many } from "../shared/project-sentence.js";
import { dayName, dayOf, moment } from "../shared/said-time.js";

const records = (n: number) => many(n, "record", "records");
/** "at 09:12", "yesterday, 17:40". */
const readAt = (iso: string, now: Date) =>
  moment(iso, now).replace(/^(?=\d\d:\d\d$)/, "at ");
/** Each line's first word is as wide as the widest. */
function inColumns(rows: readonly [first: string, rest: string][]): string[] {
  const width = Math.max(0, ...rows.map(([first]) => first.length));
  return rows.map(([first, rest]) => `  ${first.padEnd(width)}  ${rest}`);
}
const more = ({ total, items }: Shown<unknown>) =>
  total > items.length
    ? [`  and ${(total - items.length).toLocaleString("en")} more`]
    : [];
const section = (heading: string, lines: readonly string[]) =>
  lines.length ? ["", heading, ...lines] : [];

const facts = (
  title: string,
  more: readonly (string | false | 0 | undefined)[],
) => [title, ...more.filter(Boolean)].join(" · ");
const waitsRow = ({
  question,
  title,
  holdsUp,
  by,
  does,
}: Waits): [string, string] => [
  question,
  facts(title, [
    holdsUp && `${records(holdsUp)} ${holdsUp === 1 ? "waits" : "wait"} for it`,
    by &&
      (does === "asks-back"
        ? `${by} asks back`
        : does === "resolves"
          ? `${by} says it is resolved: is it?`
          : `from ${by}`),
  ]),
];
const whom = (waitsFor: string | undefined) =>
  waitsFor === "agent"
    ? "an agent"
    : waitsFor === "person" || waitsFor === undefined
      ? "a person"
      : waitsFor;
function stuckRow(one: Stuck): [string, string] {
  if (one.of === "cycle")
    return [
      one.records.join(", "),
      `wait for each other, so ${one.records.length === 2 ? "neither" : "none of them"} can be started`,
    ];
  if (one.of === "code-gone")
    return [
      one.record,
      facts(one.title, ["it was built, and its code is gone"]),
    ];
  return [
    one.question,
    facts(one.title, [
      `${records(one.holdsUp!)} ${one.holdsUp === 1 ? "waits" : "wait"} for it`,
      `${whom(one.waitsFor)} is to answer`,
    ]),
  ];
}

/** `Q1@work`, `Q2@work`: "Q1 and Q2, asked in worktree work". */
function askedThere(questions: readonly string[]): string {
  const parts = questions.map((one) => one.split("@") as [string, string]),
    [, worktree] = parts[0]!;
  return parts.every(([, other]) => other === worktree)
    ? `${parts.map(([id]) => id).join(" and ")}, asked in worktree ${worktree}`
    : questions.join(" and ");
}
/** How far the version is, beyond what the first sentence says. */
function howFarLines({
  version,
  recordsInPlan: all,
  happened,
}: ProjectReport): string[] {
  if (!all)
    return [
      version?.open
        ? "  Plan the first record: pymtheg plan add R1 --title TITLE"
        : "  Plan what you build, in a version. Start one: pymtheg plan start v1",
    ];
  const inPlan = `The plan has ${records(all)}`;
  if (!version?.open)
    return [`  ${inPlan}. Start a version: pymtheg plan start ID`];
  const {
      total,
      done,
      canBuild,
      toAnswer,
      answeredElsewhere,
      builtElsewhere,
      waitsElsewhere,
      codeGone,
      unchecked,
      staleFiles = [],
    } = version,
    left = total - done;
  if (!total)
    return [
      `  ${inPlan}, ${all === 1 ? "and it is not" : "none of them"} in this version. Add ${all === 1 ? "it" : "one"}: pymtheg plan add RECORD`,
    ];
  if ("unknown" in happened.built)
    return [
      "  What is built is not known: the code has not been read.",
      "  Read it: pymtheg graph index",
    ];
  const [first, ...others] = staleFiles,
    stale = first
      ? [
          `  ${first}${others.length ? ` and ${many(others.length, "other file", "other files")}` : ""} changed since the code was read, so this may be out of date.`,
          "  Read it again: pymtheg graph index",
        ]
      : [];
  if (!left)
    return stale.length
      ? stale
      : ["  Finish it, and start the next: pymtheg plan finish ID"];
  const waits =
    left -
    canBuild -
    toAnswer -
    answeredElsewhere -
    (builtElsewhere?.count ?? 0) -
    (waitsElsewhere?.count ?? 0) -
    codeGone -
    unchecked;
  if (canBuild === left)
    return [
      left === 1
        ? "  1 record is left, and it can be started now."
        : `  ${records(left)} are left, and all can be started now.`,
      ...stale,
    ];
  return [
    `  ${records(left)} ${left === 1 ? "is" : "are"} left: ${[
      canBuild && `${canBuild.toLocaleString("en")} can be started now`,
      toAnswer &&
        `${many(toAnswer, "is a question", "are questions")} to answer`,
      answeredElsewhere &&
        `${many(answeredElsewhere, "is a question answered", "are questions answered")} in another worktree`,
      waits > 0 &&
        `${waits.toLocaleString("en")} ${waits === 1 ? "waits" : "wait"} for others`,
      builtElsewhere &&
        `${builtElsewhere.count.toLocaleString("en")} ${builtElsewhere.count === 1 ? "is" : "are"} built in worktree${builtElsewhere.worktrees.length === 1 ? "" : "s"} ${builtElsewhere.worktrees.join(" and ")} and not here yet`,
      waitsElsewhere &&
        `${waitsElsewhere.count.toLocaleString("en")} ${waitsElsewhere.count === 1 ? "waits" : "wait"} for ${askedThere(waitsElsewhere.questions)}`,
      codeGone && `the code of ${codeGone.toLocaleString("en")} is gone`,
      unchecked &&
        `the code of ${unchecked.toLocaleString("en")} could not be checked`,
    ]
      .filter(Boolean)
      .join(", ")}.`,
    ...stale,
  ];
}

/** One kind of what happened: how many, then the newest. */
function kindLines(
  n: number,
  [one, some]: [string, string],
  items: readonly string[],
  /** There can be more. */
  isPart = false,
): string[] {
  if (!n) return [];
  const shown = items.slice(0, n);
  return [
    `  ${isPart ? "At least " : ""}${many(n, one, some)}${n > shown.length ? ", the newest" : ""}:`,
    ...shown.map((line) => `    ${line}`),
  ];
}
/** Whether the history that is here begins after that time. */
const isPart = ({ knownFrom }: { knownFrom?: string }, since: string) =>
  knownFrom !== undefined && knownFrom > since;
function happenedLines(
  { built, changes, answered, resolved }: Counted,
  since: string,
) {
  return [
    ...("count" in built
      ? kindLines(
          built.count,
          ["record got its code", "records got their code"],
          built.latest.map(({ record, title }) => `${record}  ${title}`),
        )
      : []),
    ...("count" in changes
      ? kindLines(
          changes.count,
          [
            `change reached ${changes.branch}`,
            `changes reached ${changes.branch}`,
          ],
          changes.latest.map(({ title, number }) => facts(title, [number])),
          isPart(changes, since),
        )
      : []),
    ...kindLines(
      answered.count,
      ["question was answered", "questions were answered"],
      answered.latest.map(
        ({ question, title, answer, by }) =>
          `${question}  ${title} ${by ? `${by}: ` : ""}${answer}`,
      ),
    ),
    ...("count" in resolved
      ? kindLines(
          resolved.count,
          [
            "piece of feedback was resolved",
            "pieces of feedback were resolved",
          ],
          resolved.latest.map(
            ({ question, title, by, became }) =>
              `${question}  ${facts(title, [by, became && `became ${became.record}`])}`,
          ),
        )
      : []),
  ];
}
/** What is not known is said, and does not stand there as none. */
const unknownLines = (
  { built, changes, resolved }: Counted,
  since: string,
  now: Date,
): string[] =>
  [
    "hasUndated" in built &&
      built.hasUndated &&
      "A record built by changing older code is not counted here: the day is not known.",
    "knownFrom" in changes &&
      isPart(changes, since) &&
      `What reached ${changes.branch} before ${dayName(new Date(changes.knownFrom), now)} is not known: Git here goes back no further.`,
    "unknown" in changes &&
      changes.unknown === "not-trusted" &&
      "What reached the main branch is not known: this project is not trusted, so Git is not asked.",
    "unknown" in changes &&
      changes.unknown === "not-read" &&
      "What reached the main branch is not known: Git gave no answer.",
    "unknown" in resolved &&
      "What feedback was resolved is not known: it cannot be read.",
  ].flatMap((one) => (one ? [`  ${one}`] : []));

const unreadableLines = (
  one: ProjectReport["forYou"]["unreadable"],
): string[] => {
  if (!one) return [];
  const { feedback, worktrees } = one;
  return [
    ...(feedback
      ? [
          `  ${many(feedback, "piece of feedback", "pieces of feedback")} cannot be read and may be for you. Which: pymtheg feedback`,
        ]
      : []),
    ...worktrees.map(
      (folder) =>
        `  The worktree ${folder} cannot be read from here: what is asked there is not known.`,
    ),
  ];
};
export function reportLines(report: ProjectReport, now: Date): string[] {
  const { sentence, since, forYou, stuck, comingNext } = report;
  const happened = happenedLines(report.happened, since.at);
  const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);
  return [
    sentence,
    ...(report.said ? ["", ...saidHead(report.said.newest, now)] : []),
    // The sentence says it where nothing does.
    ...section("For you", [
      ...inColumns(forYou.items.map(waitsRow)),
      ...more(forYou),
      ...(forYou.items[0]
        ? [
            `  Read and answer: pymtheg questions read ${forYou.items[0].question}`,
          ]
        : []),
      ...unreadableLines(forYou.unreadable),
    ]),
    ...section("How far", howFarLines(report)),
    ...(report.said ? saidSections(report.said.newest) : []),
    ...(report.said ? otherReports(report.said, now) : []),
    ...section("Stuck", [
      ...inColumns(stuck.items.map(stuckRow)),
      ...more(stuck),
    ]),
    // What is built already may stand among it, where that is not known.
    ...("unknown" in report.happened.built
      ? []
      : section("Next", [
          ...inColumns(
            comingNext.items.map(({ record, title }) => [record, title]),
          ),
          ...more(comingNext),
        ])),
    ...section(
      since.nothingSince
        ? `Nothing new since you read this ${readAt(since.nothingSince, now)}. It said then:`
        : since.because === "read"
          ? `Since you last read this, ${readAt(since.at, now)}`
          : capital(since.said),
      [
        ...(happened.length
          ? happened
          : since.late
            ? []
            : ["  Nothing that is counted here happened."]),
        ...(since.late
          ? [
              `  ${since.late.count.toLocaleString("en")} more with an older day ${since.late.count === 1 ? "was" : "were"} not here when you read this before. All of it: pymtheg report --since ${dayOf(since.late.from)}`,
            ]
          : []),
        ...unknownLines(report.happened, since.at, now),
      ],
    ),
  ];
}
