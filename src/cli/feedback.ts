// SPDX-License-Identifier: MIT
/** `pymtheg feedback …`: saying what one notices, and what became of it.
 * Arguments and wording only; the rest is architecture/feedback-*.ts. */
import { parseArgs } from "node:util";
import { projectRoot } from "../architecture/code-links-store.js";
import {
  sayFeedback,
  takeBackFeedback,
  takeFeedback,
  writeToFeedback,
  type FeedbackChanged,
  type Place,
} from "../architecture/feedback-change.js";
import {
  listFeedback,
  readFeedback,
  type AboutNow,
  type FeedbackDetail,
  type FeedbackList,
  type FeedbackRow,
} from "../architecture/feedback-read.js";
import type { Does } from "../architecture/question-talk.js";
import { errorMessage } from "../shared/error-message.js";
import { commandLine, optionWords } from "./command-line.js";
import { initialiseForCliWrite } from "./main-trust.js";
import {
  doing,
  indented,
  resolvedWords,
  speaker,
  spoken,
  target,
  toldFailure,
  usage,
  wholeNumber,
} from "./speaking.js";
import { designWaits } from "./waiting.js";

export const feedbackUsage = `pymtheg feedback [SUBCOMMAND] [--root DIRECTORY] [--json]
  [list] [--resolved] [--limit N] [--offset N]
                                         the open ones, first what waits for you; or those that
                                         are resolved
  say TEXT [--about PLACE]...            say what you notice. PLACE is a record (R1), a file or a
                                         line (src/store.ts:40); without one it is about the
                                         project. A line is found again when it has moved
  read FEEDBACK [--limit N] [--offset N] what was said, where that is now, and all under it
  write FEEDBACK TEXT                    say something under it
  ask-back FEEDBACK TEXT                 ask the other side; it is their turn then
  resolve FEEDBACK [TEXT]                it is done; what an agent says so waits for a person to
                                         agree
  reopen FEEDBACK [TEXT]                 it is not resolved
  take-back FEEDBACK                     remove your own, while nobody else has written under it
It waits for an agent, and for a person where an agent began it or asks back.
You are a person, called as in Git's user.name if you trust this project, or --by NAME.
An agent says so: --agent NAME.
`;

const options = {
  root: { type: "string" },
  json: { type: "boolean" },
  by: { type: "string" },
  agent: { type: "string" },
  about: { type: "string", multiple: true },
  resolved: { type: "boolean" },
  limit: { type: "string" },
  offset: { type: "string" },
} as const;
type Option = keyof typeof options;
const always: readonly Option[] = ["root", "json", "by", "agent"];
/** What each subcommand takes: its options, and its words. */
const takes: Record<string, { options: readonly Option[]; words: number }> = {
  list: { options: ["resolved", "limit", "offset"], words: 0 },
  read: { options: ["limit", "offset"], words: 1 },
  say: { options: ["about"], words: 1 },
  write: { options: [], words: 2 },
  "ask-back": { options: [], words: 2 },
  resolve: { options: [], words: 2 },
  reopen: { options: [], words: 2 },
  "take-back": { options: [], words: 1 },
};
const writes: Record<string, Does | undefined> = {
  write: undefined,
  "ask-back": "asks-back",
  resolve: "resolves",
  reopen: "opens",
};

/** `src/a.ts:4`, `src/a.ts` or `R1`: what has a slash or a dot is a file. */
function placeOf(text: string): Place {
  const [, path = text, line] = /^(.+?):(\d{1,9})$/.exec(text) ?? [];
  return line !== undefined || /[/.]/.test(path)
    ? {
        of: "file",
        path: path.replace(/^\.\//, ""),
        ...(line === undefined ? {} : { line: Number(line) }),
      }
    : { of: "record", id: text };
}

const placeWords = (one: AboutNow): string => {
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
function placeLines(one: AboutNow): string[] {
  const heading = `About ${placeWords(one)}`;
  if (one.of !== "file" || !("wasLine" in one)) return [heading];
  const { lines, line, nowAt = [], text } = one;
  if (lines)
    return [
      `${heading}:`,
      ...lines.map(({ line: number, text }) =>
        `  ${String(number).padStart(5)} ${number === line ? ">" : " "} ${text}`.trimEnd(),
      ),
    ];
  return [
    `${heading}. ${nowAt.length ? `${nowAt.length} lines have these words now: ${nowAt.slice(0, 20).join(", ")}` : `The line is gone. It was: ${text}`}`,
  ];
}

const waiting = ({
  waitsFor,
  resolved,
}: Pick<FeedbackChanged, "waitsFor" | "resolved">) =>
  resolved?.isClaim
    ? "It waits for a person to agree."
    : waitsFor === undefined
      ? "It is resolved."
      : `It waits for ${target(waitsFor)}.`;
const firstLine = (words: string) => {
  const [line = ""] = words.split("\n");
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
};
function rowLines({ question, title, last, waitsFor, ...row }: FeedbackRow) {
  const { waitsForYou, resolved, about, by } = row;
  const facts = [
    last
      ? `${spoken(last.by)}${doing[last.does ?? ""] ?? ""}${last.words ? `: “${firstLine(last.words)}”` : ""}`
      : `${spoken(by)} said so`,
    ...(waitsFor !== undefined && !waitsForYou
      ? [`waits for ${target(waitsFor)}`]
      : []),
    ...(resolved && !last?.does ? resolvedWords(resolved) : []),
    ...about.slice(0, 3).map(placeWords),
  ];
  return [`  ${question}  ${title}`, `      ${facts.join(" · ")}`];
}
type Again = (more: { offset: string }) => string;
const more = (nextOffset: number | null, again: Again) =>
  nextOffset === null ? [] : [`More: ${again({ offset: String(nextOffset) })}`];
function listLines(list: FeedbackList, isResolved: boolean, again: Again) {
  const { waitsForYou, waitsForOthers, resolved, unreadable, items } = list;
  if (!waitsForYou && !waitsForOthers && !resolved && !unreadable.length)
    return ["No feedback yet. Say something: pymtheg feedback say TEXT"];
  const yours = items.filter((one) => one.waitsForYou),
    others = items.filter((one) => !one.waitsForYou);
  return [
    ...(isResolved
      ? [`${resolved} resolved`, ...items.flatMap(rowLines)]
      : [
          `${waitsForYou} for you`,
          ...yours.flatMap(rowLines),
          `${waitsForOthers} for others`,
          ...others.flatMap(rowLines),
          ...(resolved ? [`${resolved} resolved`] : []),
        ]),
    ...unreadable
      .slice(0, 5)
      .map(
        (folder) => `.pymtheg/design/talk/${folder}/start.json cannot be read`,
      ),
    ...more(list.nextOffset, again),
  ];
}
function detailLines(detail: FeedbackDetail, again: Again): string[] {
  const { question, title, by, at, words, waitsFor, resolved, talk } = detail;
  return [
    `${question}  ${title}`,
    [
      `${spoken(by)}, ${at.slice(0, 10)}`,
      ...(waitsFor === undefined ? [] : [`waits for ${target(waitsFor)}`]),
      ...resolvedWords(resolved),
    ].join(" · "),
    ...(words.trim() === title ? [] : indented(words)),
    ...detail.about.flatMap(placeLines),
    ...(talk.messages.length ? ["Under it, the latest first:"] : []),
    ...talk.messages.flatMap(({ by, at, words, does }) => [
      `  ${spoken(by)} · ${at}${doing[does ?? ""] ?? ""}`,
      ...(words ? indented(words, "     ") : []),
    ]),
    ...(talk.unreadable
      ? [
          `${talk.unreadable} of its files in .pymtheg/design/talk/ cannot be read`,
        ]
      : []),
    ...more(talk.nextOffset, again),
  ];
}
function changedLine(sub: string, done: FeedbackChanged): string {
  const { question, resolved } = done;
  if (sub === "say")
    return done.already
      ? `Said before: ${question}. ${waiting(done)}`
      : `Said: ${question}. ${waiting(done)} It goes with the design into Git.`;
  if (done.already) return `${question} says that already. ${waiting(done)}`;
  if (sub === "resolve")
    return resolved?.isClaim
      ? `${resolved.by.name} says that ${question} is resolved. ${waiting(done)}`
      : `${question} is resolved.`;
  return sub === "reopen"
    ? `${question} is open again. ${waiting(done)}`
    : `Written under ${question}. ${waiting(done)}`;
}

export async function feedbackCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  let sub = "list";
  designWaits("feedback", signal);
  try {
    let parsed;
    try {
      parsed = parseArgs({ args, options, allowPositionals: true });
    } catch (error) {
      throw usage(errorMessage(error));
    }
    const { values, positionals } = parsed;
    sub = positionals.shift() ?? "list";
    const allowed = takes[sub];
    if (!allowed)
      throw usage(
        `Unknown subcommand ${sub}. Use ${Object.keys(takes).join(", ")}.`,
      );
    for (const option of Object.keys(values) as Option[])
      if (!allowed.options.includes(option) && !always.includes(option))
        throw usage(`feedback ${sub} does not take --${option}.`);
    if (positionals.length > allowed.words)
      throw usage(`Too many words after ${sub}. Put a text in quotes.`);
    const [first, second] = positionals;
    const page = {
      ...wholeNumber("limit", values.limit),
      ...wholeNumber("offset", values.offset),
    };
    const feedback = () => {
      if (first === undefined)
        throw usage(`Which feedback? feedback ${sub} F-7K3M`);
      return first;
    };
    const again: Again = (more) =>
      commandLine([
        "pymtheg",
        "feedback",
        sub,
        ...positionals,
        ...optionWords(values, Object.keys(more)),
        ...optionWords(more),
      ]);
    const isWrite = sub !== "list" && sub !== "read";
    if (isWrite) await initialiseForCliWrite(values.root, signal);
    const root = await projectRoot(values.root),
      { is, name, who } = await speaker(values, root, signal),
      you = { is, ...(name ? { name } : {}) },
      common = { root, signal };
    await takeFeedback(common);
    let data: object, lines: string[];
    if (sub === "list") {
      const isResolved = !!values.resolved;
      const list = await listFeedback({ ...common, you, isResolved, ...page });
      data = list;
      lines = listLines(list, isResolved, again);
    } else if (sub === "read") {
      const detail = await readFeedback({
        ...common,
        feedback: feedback(),
        you,
        ...page,
      });
      data = detail;
      lines = detailLines(detail, again);
    } else if (sub === "take-back") {
      const done = await takeBackFeedback({
        ...common,
        by: who(),
        feedback: feedback(),
      });
      data = done;
      lines = [`Took ${done.question} back: ${done.title}`];
    } else {
      const done =
        sub === "say"
          ? await sayFeedback({
              ...common,
              by: who(),
              words: first ?? "",
              about: (values.about ?? []).map(placeOf),
            })
          : await writeToFeedback({
              ...common,
              by: who(),
              feedback: feedback(),
              words: second,
              does: writes[sub],
            });
      data = done;
      lines = [changedLine(sub, done)];
    }
    process.stdout.write(
      json
        ? JSON.stringify({ ...data, command: sub, exitCode: 0 }) + "\n"
        : lines.join("\n") + "\n",
    );
    return 0;
  } catch (error) {
    return toldFailure(error, { command: sub, json, signal });
  }
}
