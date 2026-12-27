// SPDX-License-Identifier: MIT
// How the parts of a question are said.
import type { AnsweredQuestion } from "../../../src/architecture/questions-change";
import type { QuestionRow } from "../../../src/architecture/questions-list";
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import { counted } from "../app-helpers";
import { shownState } from "../ui/state";

/** For whom: a name, or one of a kind. */
export const forWhom = (target: string) =>
  target === "person"
    ? "a person"
    : target === "agent"
      ? "an agent"
      : target === "anyone"
        ? "anyone"
        : target;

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

/** The last that was said to a question, as news of it. */
export function lastWords({ title, asked, turns, talk }: QuestionPage) {
  const message = talk.messages[0],
    turn = turns[0];
  if (message && message.at > (turn?.at ?? ""))
    return `${message.by.name} ${
      message.does === "resolves"
        ? "says it is resolved"
        : message.does === "asks-back"
          ? "asks back"
          : "writes"
    }: ${title}`;
  return turn
    ? `${turn.by.name} answers: ${title}`
    : `${asked.by?.name ?? "Somebody"} asks: ${title}`;
}

/** What was just done to a question, in a sentence, and what it left behind. */
export interface Said {
  words: string;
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

/** The line below a question in the list. */
export function rowWords(row: QuestionRow, you: string | null) {
  const { stands, waitsForYou, waitsFor, askedBy, holdsUp, resolved } = row;
  const held =
    holdsUp > 0 && `holds up ${counted(holdsUp, "record", "records")}`;
  const parts =
    stands === "answered"
      ? [
          row.answer,
          row.answeredBy,
          ...Object.entries(row.became ?? {}).map(
            ([state, count]) => `${count} ${shownState(state).word}`,
          ),
        ]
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
