// SPDX-License-Identifier: MIT
/** `pymtheg feedback …`: saying what one notices, and what became of it.
 * Arguments and wording only; the rest is architecture/feedback-*.ts. */
import { parseArgs } from "node:util";
import {
  sayFeedback,
  takeBackFeedback,
  takeFeedback,
  wordsAndPlaces,
  writeToFeedback,
  type FeedbackChanged,
} from "../architecture/feedback-change.js";
import {
  readFeedback,
  type AboutNow,
  type FeedbackDetail,
} from "../architecture/feedback-read.js";
import { listQuestions } from "../architecture/questions-list.js";
import type { Does } from "../architecture/question-talk.js";
import { errorMessage } from "../shared/error-message.js";
import { commandLine, optionWords } from "./command-line.js";
import { becameWords, listLines, placeWords } from "./questions-list.js";
import {
  addedLines,
  leftLines,
  photoCommand,
  photoLines,
  photosAt,
} from "./photos.js";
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
  [list] [--limit N] [--offset N]        what waits for you, then for others; then what is
                                         resolved. "pymtheg questions" has it with the questions
  say TEXT [--about PLACE]... [--photo FILE]...
                                         say what you notice. PLACE is a record (R1), a file or a
                                         line (src/store.ts:40); without one it is about the
                                         project. A line is found again when it has moved
  read FEEDBACK [--limit N] [--offset N] what was said, where that is now, and all under it
  write FEEDBACK [TEXT] [--became RECORD] [--photo FILE]...
                                         say something under it, or which record came of it
  ask-back FEEDBACK TEXT                 ask the other side; it is their turn then
  resolve FEEDBACK [TEXT]                it is done; what an agent says so waits for a person to
                                         agree
  reopen FEEDBACK [TEXT]                 it is not resolved
  take-back FEEDBACK                     remove your own, while nobody else has written under it
  photo FEEDBACK PHOTO [--with-design | --remove]
                                         where a photo is. It stays on this machine until a person
                                         takes it into the design; Git then keeps it for good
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
  became: { type: "string" },
  photo: { type: "string", multiple: true },
  "with-design": { type: "boolean" },
  remove: { type: "boolean" },
  yes: { type: "boolean" },
  limit: { type: "string" },
  offset: { type: "string" },
} as const;
type Option = keyof typeof options;
const always: readonly Option[] = ["root", "json", "by", "agent"];
/** What each subcommand takes: its options, and its words. */
const takes: Record<string, { options: readonly Option[]; words: number }> = {
  list: { options: ["limit", "offset"], words: 0 },
  read: { options: ["limit", "offset"], words: 1 },
  say: { options: ["about", "photo"], words: 1 },
  write: { options: ["became", "photo"], words: 2 },
  "ask-back": { options: ["photo"], words: 2 },
  resolve: { options: ["became"], words: 2 },
  reopen: { options: [], words: 2 },
  "take-back": { options: [], words: 1 },
  photo: { options: ["with-design", "remove", "yes"], words: 2 },
};
const writes: Record<string, Does | undefined> = {
  write: undefined,
  "ask-back": "asks-back",
  resolve: "resolves",
  reopen: "opens",
};

function placeLines(one: AboutNow): string[] {
  const heading = `About ${placeWords(one)}`;
  if (one.of !== "file" || !("wasLine" in one)) return [heading];
  const { lines, line, nowAt = [], text, isCut } = one;
  if (lines)
    return [
      `${heading}:`,
      ...lines.map(({ line: number, text }) =>
        `  ${String(number).padStart(5)} ${number === line ? ">" : " "} ${text}`.trimEnd(),
      ),
    ];
  return [
    `${heading}. ${nowAt.length ? `${isCut ? "It is long, and only its beginning is known. So begin now" : `${nowAt.length} lines have these words now`}: ${nowAt.slice(0, 20).join(", ")}` : `The line is gone. It was: ${text}`}`,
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
type Again = (more: { offset: string }) => string;
function detailLines(detail: FeedbackDetail, again: Again): string[] {
  const { question, title, by, at, words, waitsFor, resolved, talk } = detail;
  return [
    `${question}  ${title}`,
    [
      `${spoken(by)}, ${at.slice(0, 10)}`,
      ...(waitsFor === undefined ? [] : [`waits for ${target(waitsFor)}`]),
      ...resolvedWords(resolved),
      ...(detail.became ? [becameWords(detail.became)] : []),
    ].join(" · "),
    ...(words.trim() === title ? [] : indented(words)),
    ...detail.about.flatMap(placeLines),
    ...photoLines(detail.photos),
    ...(talk.messages.length ? ["Under it, the latest first:"] : []),
    ...talk.messages.flatMap(({ by, at, words, does, became, photos }) => [
      `  ${spoken(by)} · ${at}${doing[does ?? ""] ?? ""}${became === undefined ? "" : ` · became ${became}`}`,
      ...(words ? indented(words, "     ") : []),
      ...photoLines(photos, "     "),
    ]),
    ...(talk.unreadable
      ? [
          `${talk.unreadable} of its files in .pymtheg/design/talk/ cannot be read`,
        ]
      : []),
    ...(talk.nextOffset === null
      ? []
      : [`More: ${again({ offset: String(talk.nextOffset) })}`]),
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
    // Looked at before anything is set up or written.
    const photos = photosAt(values.photo),
      say = { words: first ?? "", about: values.about ?? [], photos };
    const { root, is, name, who } = await speaker(
      values,
      signal,
      sub !== "list" &&
        sub !== "read" &&
        !(sub === "photo" && !values["with-design"] && !values.remove) && {
          check:
            sub === "say"
              ? (root) => void wordsAndPlaces(root, () => false, say)
              : undefined,
        },
    );
    const you = { is, ...(name ? { name } : {}) },
      common = { root, signal };
    // What others wrote is brought home when somebody looks; what is refused
    // has changed nothing.
    if (sub === "list" || sub === "read") await takeFeedback(common);
    let data: object, lines: string[];
    if (sub === "list") {
      const list = await listQuestions({
        ...common,
        only: "feedback",
        you,
        withDrafts: true,
        ...page,
      });
      data = list;
      lines = listLines(
        list,
        again,
        "No feedback yet. Say something: pymtheg feedback say TEXT",
      );
    } else if (sub === "read") {
      const detail = await readFeedback({
        ...common,
        question: feedback(),
        you,
        ...(page.limit === undefined ? {} : { limit: page.limit }),
        ...(page.offset === undefined ? {} : { talkOffset: page.offset }),
      });
      data = detail;
      lines = detailLines(detail, again);
    } else if (sub === "take-back") {
      const done = await takeBackFeedback({
        ...common,
        by: who(),
        question: feedback(),
      });
      data = done;
      lines = [
        `Took ${done.question} back: ${done.title}`,
        ...leftLines(done.left),
      ];
    } else if (sub === "photo") {
      ({ data, lines } = await photoCommand(
        { ...common, question: feedback() },
        second,
        {
          withDesign: !!values["with-design"],
          yes: !!values.yes,
          remove: !!values.remove,
        },
        who,
        () =>
          commandLine([
            "pymtheg",
            "feedback",
            sub,
            ...positionals,
            ...optionWords(values),
          ]),
      ));
    } else {
      const done =
        sub === "say"
          ? await sayFeedback({ ...common, ...say, by: who() })
          : await writeToFeedback({
              ...common,
              by: who(),
              question: feedback(),
              words: second,
              does: writes[sub],
              became: values.became,
              photos,
            });
      data = done;
      lines = [changedLine(sub, done), ...addedLines(done.already ? {} : done)];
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
