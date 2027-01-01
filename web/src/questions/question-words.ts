// SPDX-License-Identifier: MIT
// How the parts of a question are said.
import type { AnsweredQuestion } from "../../../src/architecture/questions-change";
import type { QuestionRow } from "../../../src/architecture/questions-list";
import type { FeedbackRow } from "../../../src/architecture/feedback-read";
import type { SaidRow } from "../../../src/architecture/said-about";
import type {
  FeedbackPage,
  QuestionPage,
} from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { shownRecordId } from "../display";
import { shownItemState } from "../ui/state";

/** For whom: a name, or one of a kind. */
export const forWhom = (target: string) =>
  target === "person"
    ? "a person"
    : target === "agent"
      ? "an agent"
      : target === "anyone"
        ? "anyone"
        : target;

/** What whoever gave an answer did with it. */
export const answerVerb = ({ isTold }: { isTold?: true | undefined }) =>
  isTold ? "says" : "decided";

/** Who asked whom, as whoever looks would say it. */
export function whoAsks(
  asker: string | undefined,
  you: string | null,
  target?: string,
) {
  if (asker && asker === you)
    return target && target !== "person"
      ? `You asked ${forWhom(target)}`
      : "You asked";
  return `${asker ?? "Somebody"} asks`;
}

/** Asking back, by the name it goes to; one of a kind by who it was. */
export function askBackWords({ asksBack, asked, turns, talk }: QuestionPage) {
  const name =
    asksBack === "agent"
      ? [asked, ...turns, ...talk.messages].find(({ by }) => by?.is === "agent")
          ?.by?.name
      : asksBack === "person" || asksBack === "anyone"
        ? undefined
        : asksBack;
  return name ? `Ask ${name} back` : "Ask back";
}

const writes = (does: string | undefined) =>
  does === "resolves"
    ? "says it is resolved"
    : does === "asks-back"
      ? "asks back"
      : does === "opens"
        ? "opened it again"
        : "writes";
/** The latest that is a turn of the talk: photos of an answer are none. */
export const lastTurn = ({ messages }: QuestionPage["talk"]) =>
  messages.find(({ partOf }) => partOf === undefined);
/** The last that was said to a question, as news of it. */
export function lastWords(
  page: ({ kind: "question" } & QuestionPage) | FeedbackPage,
) {
  if (page.kind === "feedback") {
    const { title, by, talk } = page,
      last = talk.messages[0];
    return `${(last?.by ?? by).name} ${last ? writes(last.does) : "says"}: ${title}`;
  }
  const { title, asked, turns, talk } = page;
  const message = lastTurn(talk),
    turn = turns[0];
  if (message && message.at > (turn?.at ?? ""))
    return `${message.by.name} ${writes(message.does)}: ${title}`;
  return turn
    ? `${turn.by.name} answers: ${title}`
    : `${asked.by?.name ?? "Somebody"} asks: ${title}`;
}

/** What was just done to a question, in a sentence, and what it left behind. */
export interface Said {
  words: string;
  /** What did not come of it. */
  warning?: string;
  /** How many answers and messages there were then. */
  turns: number;
  messages: number;
  /** What stood then, where the sentence says so. */
  stood?: string;
  /** For whom it waited then. */
  waitsFor: string | undefined;
}
/** The sentence while it is the last word: nothing once somebody has said
 * something since, it waits for another side, or the plan says something
 * else. Until it is read again nothing speaks against it. */
export const stillSaid = (
  { words, turns, messages, stood, waitsFor }: Said,
  now: QuestionPage,
) => {
  const { turnsTotal, talk, answer } = now;
  if (turnsTotal > turns || talk.total > messages) return "";
  const isRead = turnsTotal === turns && talk.total === messages;
  return isRead &&
    (now.waitsFor !== waitsFor ||
      (stood !== undefined && answer?.title !== stood))
    ? ""
    : words;
};

/** The agents that go by what stood before: one need not go and tell them. */
export function seenWords(seenBy: readonly string[] = []) {
  if (!seenBy.length) return "";
  const names = new Intl.ListFormat("en").format(seenBy);
  return ` ${names} had seen the old answer and will be told.`;
}

/** An answer that the plan does not follow: its giver could not know that the
 * decision was changed there. */
export const overruledWords = (
  { title, by }: NonNullable<QuestionPage["overruled"]>,
  stands: string | undefined,
  you: string | null,
) =>
  `${by === undefined ? "Somebody" : by === you ? "You" : by} answered “${title}” before the decision was changed in the plan. ${
    stands === undefined
      ? "What the plan says is not accepted yet."
      : `“${stands}” stands; change the answer if it should not.`
  }`;

/** What became of an answer. */
export function answerWords({
  isSuggestion,
  waitsFor,
  answer,
  seenBy,
}: AnsweredQuestion): Pick<Said, "words" | "stood" | "waitsFor"> {
  if (isSuggestion)
    return {
      waitsFor,
      words: `Added as a suggestion.${waitsFor ? ` It still waits for ${forWhom(waitsFor)}.` : ""}`,
    };
  const seen = seenWords(seenBy);
  return answer
    ? {
        waitsFor,
        words: `Decided: ${answer.title}${seen && `.${seen}`}`,
        stood: answer.title,
      }
    : { waitsFor, words: `Answered.${seen}` };
}

/** After an answer, or the asking, that counts though its photos failed. */
export const photosLeftWords = (why: string) =>
  `The photos did not go along: ${why.replace(/[.!]*$/, ".")}`;

/** "2 done", "1 to decide": those that are called the same together. */
function cameOfWords(cameOf: NonNullable<QuestionRow["cameOf"]>): string[] {
  const counts = new Map<string, number>();
  for (const { kind, state, count } of cameOf) {
    const { word } = shownItemState(state, kind);
    counts.set(word, (counts.get(word) ?? 0) + count);
  }
  return [...counts].map(([word, count]) => `${count} ${word}`);
}
/** The line below a question in the list. */
export function rowWords(row: QuestionRow, you: string | null) {
  const { stands, waitsForYou, waitsFor, askedBy, holdsUp, resolved } = row;
  const held =
    holdsUp > 0 && `holds up ${counted(holdsUp, "record", "records")}`;
  const parts =
    stands === "answered"
      ? [row.answer, row.answeredBy, ...cameOfWords(row.cameOf ?? [])]
      : stands === "set-aside"
        ? [askedBy, "set aside"]
        : [
            resolved?.isClaim
              ? `${resolved.by.name} says it is resolved`
              : whoAsks(askedBy, you),
            !waitsForYou && waitsFor && `waits for ${forWhom(waitsFor)}`,
            held,
          ];
  if (row.draftForYou) parts.push("a note for you, only here");
  return parts.filter(Boolean).join(" · ");
}

/** A place that something is about, as one would say it. */
export function placeWords(about: FeedbackRow["about"][number]) {
  if ("isUnknown" in about) return "a place this Studio does not know";
  if ("id" in about) return shownRecordId(about.id);
  const line = about.line ?? about.wasLine;
  return about.path + (line === undefined ? "" : `, line ${line}`);
}
/** An agent says that it is resolved; a person resolves it. */
export const resolvedWords = (
  { by, isClaim }: NonNullable<FeedbackRow["resolved"]>,
  you: string | null,
) =>
  `${by.name === you ? "You" : by.name} ${isClaim ? "says it is resolved" : "resolved it"}`;
/** The line below something that was said, in the list. */
export function feedbackWords(
  row: SaidRow & Partial<Pick<FeedbackRow, "about">>,
  you: string | null,
) {
  const { by, last, resolved, waitsFor, waitsForYou, became, about = [] } = row;
  const who = (name: string) => (name === you ? "You" : name);
  return [
    resolved
      ? resolvedWords(resolved, you)
      : last
        ? `${who(last.by.name)}${last.by.name === you ? " wrote" : ` ${writes(last.does)}`}`
        : `${who(by.name)} said it`,
    !waitsForYou && waitsFor && `waits for ${forWhom(waitsFor)}`,
    became &&
      `became ${shownRecordId(became.record)}${became.state ? `, ${shownItemState(became.state, became.kind ?? "").word}` : ""}`,
    about.length > 0 && `about ${about.map(placeWords).join(", ")}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
