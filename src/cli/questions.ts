// SPDX-License-Identifier: MIT
/** `pymtheg questions …`: what waits for whom, and answering it. Arguments
 * and wording only; the rest is architecture/questions-*.ts. */
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import type { Does } from "../architecture/question-talk.js";
import { projectRoot } from "../architecture/code-links-store.js";
import { PlanVersionError } from "../architecture/plan-versions.js";
import { askSchema, replySchema, type Who } from "../architecture/question.js";
import {
  answerQuestion,
  askQuestion,
  takeAnswers,
  takeBackAnswer,
  withdrawQuestion,
  writeToQuestion,
  type AnsweredQuestion,
  type TakenAnswer,
} from "../architecture/questions-change.js";
import {
  listQuestions,
  readQuestion,
  type Question,
  type QuestionDetail,
  type QuestionList,
  type QuestionRow,
  type Resting,
} from "../architecture/questions-read.js";
import {
  discardDrafts,
  draftOf,
  shareDraft,
  type DraftsGone,
} from "../architecture/questions-drafts.js";
import {
  lookedAt,
  type ChangedAnswer,
} from "../architecture/questions-seen.js";
import { nameInGit } from "../project/git-name.js";
import { errorMessage } from "../shared/error-message.js";
import { commandLine, optionWords } from "./command-line.js";
import { initialiseForCliWrite } from "./main-trust.js";
import { designWaits } from "./waiting.js";

export const questionsUsage = `pymtheg questions [SUBCOMMAND] [--root DIRECTORY] [--json]
  [list] [--limit N] [--offset N]        what waits for you, then for others, by how much work
                                         it holds up; then what is answered
  read QUESTION [--limit N] [--offset N] its choices, what it holds up, and its answers
  ask TITLE [--situation TEXT] [--for person|agent|anyone|NAME] [--about RECORD]... [--waits]
                                         --waits: these records cannot be built without the
                                         answer, and wait for it
  ask --file FILE                        a question with choices, as JSON: {title, situation?,
                                         for?, choices?: [{title, means?, id?}], pick?: {choice,
                                         why?}, meanwhile?: waits|goes-on, about?: [{of: "record",
                                         id} | {of: "file", path, line?}]}
  answer QUESTION CHOICE [--words TEXT]  choose; that decides it, if it waits for you
  answer QUESTION --words TEXT [--title TEXT]
                                         in your own words; that settles it just as well
  answer QUESTION --agree [--words TEXT] agree to what was said last: that decides it
  answer QUESTION --file FILE            with choices for the other side, as JSON: {words?,
                                         choices, pick?, meanwhile?, about?}
      [--seen N]                         refuse if there are more than N answers by now
      [--even-if-built]                  although something is built on the answer before
  take-back QUESTION [--seen N] [--even-if-built]
                                         undo your own last answer, while nobody has said anything
                                         since; what waited waits again
  write QUESTION TEXT                    say something about it; it settles nothing
  ask-back QUESTION TEXT                 ask the other side; it is their turn then
  resolve QUESTION [TEXT]                no more to say about an answered question; what an
                                         agent says so waits for a person to agree
  reopen QUESTION [TEXT]                 it is not resolved
  withdraw QUESTION [--reason TEXT]      set it aside; nothing waits for it any more
  draft QUESTION TEXT                    say something only here, on this machine: to think it
                                         over, with an agent too. read shows it
  share QUESTION [DRAFT]... [--answer] [--words TEXT | --yes] [--even-if-built]
                                         a person says it for all, as a remark or as the answer.
                                         Shows first what would go; the named drafts are then gone
  discard QUESTION DRAFT...              throw drafts away
A question asked in another worktree of this repository is there too, as Q1@WORKTREE.
You are a person, called as in Git's user.name if you trust this project, or --by NAME.
An agent says so: --agent NAME.
`;

const usage = (message: string) =>
  new PlanVersionError("invalid-input", message);

async function fromFile<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    throw usage(`${path} cannot be read as JSON: ${errorMessage(error)}`);
  }
  return checked(schema, value, path);
}
function checked<T>(schema: z.ZodType<T>, value: unknown, from: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw usage(
    `${from}: ${parsed.error.issues
      .slice(0, 3)
      .map(({ path, message }) =>
        path.length ? `${path.join(".")}: ${message}` : message,
      )
      .join("; ")}`,
  );
}

const records = (count: number) => `${count} record${count === 1 ? "" : "s"}`;
const target = (waitsFor: string) =>
  waitsFor === "person"
    ? "a person"
    : waitsFor === "agent"
      ? "an agent"
      : waitsFor;

function rowLines(row: QuestionRow): string[] {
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
const unreadLines = (unread: readonly string[] = []) =>
  unread.map(
    (folder) =>
      `Cannot read the worktree ${folder} from here: its questions come only through Git.`,
  );
const overruledWords = (
  { title, by }: NonNullable<TakenAnswer["overruled"]>,
  stands: string | undefined,
) =>
  `${by ?? "Somebody"} answered “${title}” before the decision was changed in the plan. ${stands === undefined ? "What it says there is not accepted yet." : `“${stands}” stands; answer again if it should not.`}`;
const changedLines = (changed: readonly ChangedAnswer[]) =>
  changed.map(
    ({
      question,
      title,
      youSaw,
      now,
      by,
      isTakenBack,
      isWithdrawn,
      isDropped,
    }) =>
      `You saw “${youSaw}” for ${question} (${title}). ${isWithdrawn ? "The question was withdrawn" : isDropped ? "The version has dropped the question" : `${isTakenBack ? "That was taken back" : "It stands no more"}: ${now === undefined ? "the question is open" : `it is “${now}” now${by ? ` (${by})` : ""}`}`}. Check what you did because of it.`,
  );
const seenWords = ({ seenBy }: { seenBy?: string[] }) =>
  seenBy
    ? ` ${seenBy.join(", ")} had seen the answer before, and will be told at the next look.`
    : "";
export const takenLines = (taken: readonly TakenAnswer[]) =>
  taken.map(
    ({ question, title, answer, by, built, overruled }) =>
      `Taken from another worktree: ${question} ${title}: ${answer === undefined ? "open again" : `${by ? `${by}: ` : ""}${answer}`}.${built ? ` ${built.join(", ")} built already, for the answer before.` : ""}${overruled ? ` ${overruledWords(overruled, answer)}` : ""}`,
  );
/** Where what was said to a question goes. */
const goesTo = (askedIn: string | undefined) =>
  askedIn
    ? `${askedIn} takes it into its plan when it next looks at its questions.`
    : "It is in the plan and goes with it into Git.";
/** This command again, with `more` in the place of the options it names. */
type Again = (more: Partial<Record<Option, string>>) => string;
function listLines(list: QuestionList, again: Again): string[] {
  const { waitsForYou, waitsForOthers, answered, setAside, items } = list;
  if (!waitsForYou && !waitsForOthers && !answered && !setAside)
    return [
      "No questions yet. Ask one: pymtheg questions ask TITLE",
      ...unreadLines(list.unread),
    ];
  const parts: [string, QuestionRow[]][] = [
    [`${waitsForYou} for you`, items.filter((one) => one.waitsForYou)],
    [
      `${waitsForOthers} for others`,
      items.filter((one) => one.stands === "waits" && !one.waitsForYou),
    ],
    [`${answered} answered`, items.filter((one) => one.stands === "answered")],
    [
      `${setAside} set aside`,
      items.filter((one) => one.stands === "set-aside"),
    ],
  ];
  return [
    ...parts.flatMap(([heading, rows], index) =>
      rows.length || index === 0 ? [heading, ...rows.flatMap(rowLines)] : [],
    ),
    ...unreadLines(list.unread),
    ...(list.draftsOnlyIn ?? []).map(
      ({ worktree, drafts: count }) =>
        `${drafts(count)} only in worktree ${worktree}: gone with it when it is removed.`,
    ),
    ...(list.nextOffset === null
      ? []
      : [`More: ${again({ offset: String(list.nextOffset) })}`]),
  ];
}

const indented = (text: string, by = "  ") =>
  text.split("\n").map((line) => by + line);
const recordLines = (
  heading: string,
  { total, records: shown }: { total: number; records: Resting[] },
) =>
  total
    ? [
        `${heading} ${records(total)}:`,
        ...shown.map(
          ({ record, title, state }) => `  ${record}  ${title} (${state})`,
        ),
        ...(total > shown.length ? [`  and ${total - shown.length} more`] : []),
      ]
    : [];
const doing: Record<string, string> = {
  "asks-back": " · asks back",
  resolves: " · says it is resolved",
  opens: " · opens it again",
};
const resolvedWords = (resolved: QuestionRow["resolved"]) =>
  resolved
    ? [
        resolved.isClaim
          ? `${resolved.by.name} says it is resolved: is it?`
          : `resolved by ${resolved.by.name}`,
      ]
    : [];
function detailLines(detail: QuestionDetail, again: Again): string[] {
  const { question, title, situation, offer, answer, waitsFor, asked } = detail;
  const said = (by: Who) =>
    by.name + (by.passedOnBy ? `, passed on by ${by.passedOnBy}` : "");
  return [
    `${question}  ${title}`,
    ...(asked.by ? [`${said(asked.by)} asks ${target(asked.for)}`] : []),
    ...(situation ? indented(situation) : []),
    ...(answer
      ? [
          `${answer.by ? `Answered by ${said(answer.by)}${answer.agreedWith ? `, who agreed with ${answer.agreedWith}` : ""}` : "Answer"}: ${answer.title}${answer.decision ? ` (${answer.decision})` : ""}`,
          ...(answer.text && answer.text !== answer.title
            ? indented(answer.text)
            : []),
        ]
      : []),
    ...(detail.overruled
      ? [overruledWords(detail.overruled, answer?.title)]
      : []),
    ...detail.alsoAnsweredBy.map((record) => `Settled by ${record}`),
    ...(waitsFor
      ? [`Waits for ${target(waitsFor)}`, ...resolvedWords(detail.resolved)]
      : detail.stands === "set-aside"
        ? ["Set aside"]
        : resolvedWords(detail.resolved)),
    ...(offer && waitsFor
      ? offer.choices.flatMap((choice) => [
          `  ${choice.id}  ${choice.title}${offer.pick?.choice === choice.id ? `  (${offer.by || "whoever asked"} would take this)` : ""}`,
          ...(choice.means ? indented(choice.means, "     ") : []),
          ...(offer.pick?.choice === choice.id && offer.pick.why
            ? indented(offer.pick.why, "     ")
            : []),
        ])
      : []),
    ...recordLines("Holds up", detail.holdsUp),
    ...(answer ? recordLines("Rests on it:", detail.rests) : []),
    ...(detail.turns.length ? ["Answers, the latest first:"] : []),
    ...detail.turns.flatMap((turn) => [
      `  ${turn.turn}  ${said(turn.by)} · ${turn.at}${turn.takesBack ? ` · took answer ${turn.takesBack} back` : ""}`,
      ...(turn.choice !== undefined ? [`     chose ${turn.choice}`] : []),
      ...(turn.agrees !== undefined
        ? [
            `     agreed to ${turn.agrees ? `answer ${turn.agrees}` : "the pick"}`,
          ]
        : []),
      ...(turn.words ? indented(turn.words, "     ") : []),
      ...(turn.choices
        ? [`     offered ${turn.choices.map(({ title }) => title).join(" | ")}`]
        : []),
    ]),
    ...(detail.talk.messages.length ? ["Talk, the latest first:"] : []),
    ...detail.talk.messages.flatMap(({ by, at, words, does }) => [
      `  ${said(by)} · ${at}${doing[does ?? ""] ?? ""}`,
      ...(words ? indented(words, "     ") : []),
    ]),
    ...(detail.onlyHere
      ? [
          "Only here, on this machine, the latest first:",
          ...detail.onlyHere.flatMap(
            ({ id, by, at, words, worktree, wasBeingShared }) => [
              `  ${id}  ${said(by)} · ${at}${worktree ? ` · only in worktree ${worktree}` : ""}${wasBeingShared ? " · was being shared when that stopped: look whether it was said, then discard it" : ""}`,
              ...indented(words, "     "),
            ],
          ),
          ...((detail.onlyHereTotal ?? 0) > detail.onlyHere.length
            ? [`  ${drafts(detail.onlyHereTotal!)} in all: --limit shows more`]
            : []),
        ]
      : []),
    ...(detail.talk.unreadable
      ? [
          `${detail.talk.unreadable} of its files in .pymtheg/design/talk/ cannot be read`,
        ]
      : []),
    ...(detail.talk.nextOffset === null
      ? []
      : [
          `More talk: ${again({ "talk-offset": String(detail.talk.nextOffset) })}`,
        ]),
    ...(detail.nextOffset === null
      ? []
      : [`More: ${again({ offset: String(detail.nextOffset) })}`]),
  ];
}
function answeredLine(done: AnsweredQuestion): string {
  const { question, answer, waitsFor } = done;
  if (done.already) return `${question} has this answer already.`;
  if (done.isSuggestion)
    return `Added to ${question} as a suggestion. ${waitsFor ? `It still waits for ${target(waitsFor)}.` : `“${answer?.title ?? ""}” stands.`}`;
  if (waitsFor)
    return `Added to ${question}. It waits for ${target(waitsFor)} now.`;
  return answer?.decision
    ? `Decided ${question}: ${answer.title} (${answer.decision})${done.replaced ? `, instead of ${done.replaced}` : ""}. ${goesTo(done.askedIn)}`
    : `Answered ${question}. ${goesTo(done.askedIn)}`;
}

const options = {
  root: { type: "string" },
  json: { type: "boolean" },
  by: { type: "string" },
  agent: { type: "string" },
  file: { type: "string" },
  situation: { type: "string" },
  for: { type: "string" },
  about: { type: "string", multiple: true },
  words: { type: "string" },
  agree: { type: "boolean" },
  title: { type: "string" },
  waits: { type: "boolean" },
  seen: { type: "string" },
  "even-if-built": { type: "boolean" },
  answer: { type: "boolean" },
  yes: { type: "boolean" },
  reason: { type: "string" },
  "talk-offset": { type: "string" },
  limit: { type: "string" },
  offset: { type: "string" },
} as const;
type Option = keyof typeof options;
/** The options each subcommand takes, beside those that all do. */
const takes: Record<string, readonly Option[]> = {
  list: ["limit", "offset"],
  read: ["limit", "offset", "talk-offset"],
  ask: ["file", "situation", "for", "about", "waits"],
  answer: ["file", "words", "title", "agree", "seen", "even-if-built"],
  "take-back": ["seen", "even-if-built"],
  withdraw: ["reason"],
  write: [],
  "ask-back": [],
  resolve: [],
  reopen: [],
  draft: [],
  share: ["answer", "words", "yes", "seen", "even-if-built"],
  discard: [],
};
/** What each kind of message does beside saying something. */
const talk: Record<string, Does | undefined> = {
  write: undefined,
  "ask-back": "asks-back",
  resolve: "resolves",
  reopen: "opens",
};
const ids = (first: string | undefined, rest: readonly string[]) => {
  if (first === undefined) throw usage("Which draft? read shows their names.");
  return [first, ...rest];
};
/** The drafts' own words, in the order they were written, and how many answers
 * there are while one looks at them. */
async function wordsOf(
  input: { root: string; signal: AbortSignal },
  question: string,
  drafts: readonly string[],
): Promise<{ words: string; seen: number }> {
  if (!drafts.length)
    throw usage("Which drafts? Name them, or say it with --words.");
  const { onlyHere = [], turnsTotal } = await readQuestion({
    ...input,
    question,
    withDrafts: true,
    limit: Number.MAX_SAFE_INTEGER,
  });
  const missing = drafts.find((id) => !onlyHere.some((one) => one.id === id));
  if (missing)
    throw usage(
      `There is no draft ${missing} under ${question} on this machine.`,
    );
  const words = onlyHere
    .filter(({ id }) => drafts.includes(id))
    .reverse()
    .map(({ words }) => words)
    .join("\n\n");
  return { words, seen: turnsTotal };
}
const drafts = (count: number) => `${count} draft${count === 1 ? "" : "s"}`;
const goneLines = ({ removed, stillThere, left }: DraftsGone) => [
  ...(removed.length ? [`Gone: ${removed.join(", ")}.`] : []),
  ...(stillThere.length
    ? [
        `Could not be removed, and still only here: ${stillThere.join(", ")}. Discard them when that folder can be written.`,
      ]
    : []),
  ...(left > stillThere.length
    ? [`${drafts(left - stillThere.length)} of it left, only here.`]
    : []),
];
const always: readonly Option[] = ["root", "json", "by", "agent"];

export async function questionsCommand(
  args: string[],
  signal: AbortSignal,
): Promise<number> {
  const json = args.includes("--json");
  let sub = "list";
  designWaits("questions", signal);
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
      if (!allowed.includes(option) && !always.includes(option))
        throw usage(`questions ${sub} does not take --${option}.`);
    const number = <Name extends "limit" | "offset" | "talk-offset" | "seen">(
      option: Name,
    ): { [name in Name]?: number } => {
      const text = values[option];
      if (text === undefined) return {};
      if (!/^\d{1,9}$/.test(text) || (option === "limit" && !Number(text)))
        throw usage(`--${option} takes a whole number.`);
      return { [option]: Number(text) } as { [name in Name]: number };
    };
    const [first, second, ...rest] = positionals;
    const takesDrafts = sub === "share" || sub === "discard";
    if (
      !takesDrafts &&
      (rest.length ||
        (second !== undefined &&
          !["answer", "draft"].includes(sub) &&
          !(sub in talk)))
    )
      throw usage(`Too many words after ${sub}. Put a text in quotes.`);
    if (sub === "list" && first !== undefined)
      throw usage(
        "questions list takes no name. To read one: questions read Q1",
      );
    const question = () => {
      if (first === undefined)
        throw usage(`Which question? questions ${sub} Q1`);
      return first;
    };
    if (values.by !== undefined && values.agent !== undefined)
      throw usage("Give --by for a person or --agent for an agent, not both.");
    const isWrite = !["list", "read"].includes(sub);
    const again: Again = (more) =>
      commandLine([
        "pymtheg",
        "questions",
        sub,
        ...positionals,
        ...optionWords(values, Object.keys(more)),
        ...optionWords(more),
      ]);
    const isFirstLook =
      sub === "share" && values.words === undefined && !values.yes;
    // A draft is no change of the plan, and to look at one is none either:
    // neither sets anything up.
    if (isWrite && !["draft", "discard"].includes(sub) && !isFirstLook)
      await initialiseForCliWrite(values.root, signal);
    const root = await projectRoot(values.root);
    const is = values.agent === undefined ? "person" : "agent";
    const name =
      (values.agent ?? values.by)?.trim() || (await nameInGit(root, signal));
    const who = (): Who => {
      if (!name) throw usage("Who are you? Add --by NAME.");
      if (name.length > 120) throw usage("A name has at most 120 characters.");
      return { name, is };
    };
    const common = {
      root,
      signal,
      source: "Saved with pymtheg questions",
    };
    // What others answered meanwhile. A checkout that cannot be written to
    // shows it all the same.
    const taken = await takeAnswers(common).catch((error: unknown) => {
      if (isWrite) throw error;
      return [];
    });
    /** What a list or a read showed. */
    const shown: Question[] = [];
    const onShown = (one: Question) => void shown.push(one);
    let data: object, lines: string[];
    if (sub === "ask") {
      if ((first === undefined) === (values.file === undefined))
        throw usage("Ask with a title, or with --file.");
      // What is typed goes before what the file says.
      const ask = checked(
        askSchema,
        {
          ...(values.file === undefined
            ? { title: first }
            : await fromFile(values.file, askSchema)),
          ...(values.situation ? { situation: values.situation } : {}),
          ...(values.waits ? { meanwhile: "waits" } : {}),
          ...(values.for ? { for: values.for } : {}),
          ...(values.about
            ? { about: values.about.map((id) => ({ of: "record", id })) }
            : {}),
        },
        "ask",
      );
      const done = await askQuestion({ ...common, ask, by: who() });
      data = done;
      lines = [
        `${done.already ? "Asked before" : "Asked"}: ${done.question}. It waits for ${target(done.waitsFor)}${done.holdsUp ? ` and holds up ${records(done.holdsUp)}` : ""}.`,
        ...(done.notHeld.length
          ? [
              `Not held up, since built, settled or kept in an imported document: ${done.notHeld.join(", ")}`,
            ]
          : []),
      ];
    } else if (sub === "answer") {
      const id = question();
      const reply = checked(
        replySchema,
        {
          ...(values.file ? await fromFile(values.file, replySchema) : {}),
          ...(second !== undefined ? { choice: second } : {}),
          ...(values.words ? { words: values.words } : {}),
          ...(values.agree ? { agree: true } : {}),
          ...(values.title ? { title: values.title } : {}),
        },
        "answer",
      );
      const done = await answerQuestion({
        ...common,
        question: id,
        reply,
        by: who(),
        ...number("seen"),
        ...(values["even-if-built"] ? { evenIfBuilt: true } : {}),
      });
      data = done;
      lines = [answeredLine(done) + seenWords(done)];
    } else if (sub === "take-back") {
      const done = await takeBackAnswer({
        ...common,
        question: question(),
        by: who(),
        ...number("seen"),
        ...(values["even-if-built"] ? { evenIfBuilt: true } : {}),
      });
      data = done;
      lines = [
        `${done.already ? "Taken back before" : "Took your answer back"}: ${done.question}.${done.answer ? ` “${done.answer.title}” stands again.` : ""}${done.waitsFor ? ` It waits for ${target(done.waitsFor)}.` : ""}${seenWords(done)}`,
      ];
    } else if (sub === "withdraw") {
      const done = await withdrawQuestion({
        ...common,
        question: question(),
        by: who(),
        ...(values.reason ? { reason: values.reason } : {}),
      });
      data = done;
      lines = [
        done.already
          ? `${done.question} was set aside before.`
          : `Set ${done.question} aside. Nothing waits for it any more.`,
      ];
    } else if (sub === "draft") {
      const done = await draftOf({
        ...common,
        question: question(),
        by: who(),
        words: second ?? "",
      });
      data = done;
      lines = [
        done.already
          ? `That is there already (${done.draft}), only here.`
          : `Only here, on this machine (${done.draft}). Nobody else gets it, and ${done.question} waits for whom it did.`,
      ];
    } else if (sub === "discard") {
      const done = await discardDrafts({
        ...common,
        question: question(),
        by: who(),
        drafts: ids(second, rest),
      });
      data = done;
      lines = goneLines(done);
    } else if (sub === "share") {
      const drafts = second === undefined ? [] : ids(second, rest),
        as = values.answer ? "answer" : "remark";
      if (values.words !== undefined && values.yes)
        throw usage("Give --words, or --yes for the words of the drafts.");
      const own =
        values.words === undefined
          ? await wordsOf(common, question(), drafts)
          : undefined;
      const words = values.words ?? own!.words;
      if (own && isFirstLook) {
        const { seen } = own;
        data = { question: question(), as, words, seen, isShared: false };
        const shared = again({
          by: who().name,
          ...(as === "answer" ? { seen: String(seen) } : {}),
        });
        lines = [
          `${as === "answer" ? `This would answer ${question()}` : `This would be written under ${question()}`}, as ${who().name}, for all to read:`,
          ...indented(words),
          "Nothing was shared. Share it so, or say it your way:",
          `  ${shared} --yes`,
          `  ${shared} --words "..."`,
        ];
      } else {
        const done = await shareDraft({
          ...common,
          question: question(),
          by: who(),
          words,
          as,
          drafts,
          ...number("seen"),
          ...(values["even-if-built"] ? { evenIfBuilt: true } : {}),
        });
        data = done;
        lines = [
          done.answer
            ? answeredLine(done.answer) + seenWords(done.answer)
            : `Written under ${done.question}, for all to read.`,
          ...goneLines(done),
        ];
      }
    } else if (sub in talk) {
      const does = talk[sub];
      const done = await writeToQuestion({
        ...common,
        question: question(),
        by: who(),
        ...(second !== undefined ? { words: second } : {}),
        ...(does ? { does } : {}),
      });
      data = done;
      lines = [
        done.already
          ? `${done.question} says that already.`
          : `Written under ${done.question}${done.waitsFor ? `. It waits for ${target(done.waitsFor)}` : ""}. It goes ${done.askedIn ? `to ${done.askedIn}, and from there ` : ""}with the design into Git.`,
      ];
    } else if (sub === "read") {
      const { "talk-offset": from } = number("talk-offset");
      const talkOffset = from === undefined ? {} : { talkOffset: from };
      const detail = await readQuestion({
        ...common,
        question: question(),
        ...number("offset"),
        ...talkOffset,
        ...number("limit"),
        withDrafts: true,
        onShown,
      });
      data = detail;
      lines = detailLines(detail, again);
    } else {
      const found = await listQuestions({
        ...common,
        you: { is, ...(name ? { name } : {}) },
        ...number("offset"),
        ...number("limit"),
        withDrafts: true,
        onShown,
      });
      data = found;
      lines = listLines(found, again);
    }
    const changed =
      !isWrite && is === "agent"
        ? await lookedAt(common, who().name, shown)
        : [];
    process.stdout.write(
      json
        ? JSON.stringify({
            ...data,
            ...(taken.length ? { taken } : {}),
            ...(changed.length ? { changed } : {}),
            command: sub,
            exitCode: 0,
          }) + "\n"
        : [...takenLines(taken), ...changedLines(changed), ...lines].join(
            "\n",
          ) + "\n",
    );
    return 0;
  } catch (error) {
    const { code: known, items } = error as {
      code?: unknown;
      items?: readonly string[];
    };
    const code = typeof known === "string" ? known : "error";
    const exitCode = signal.aborted ? 130 : 3;
    const message = errorMessage(error);
    if (json)
      process.stdout.write(
        JSON.stringify({
          command: sub,
          status: "error",
          exitCode,
          error: { code, message, ...(items?.length ? { items } : {}) },
        }) + "\n",
      );
    else
      process.stderr.write(
        message +
          (code === "answer-is-built"
            ? "\nTo change it all the same, add --even-if-built."
            : "") +
          "\n",
      );
    return exitCode;
  }
}
