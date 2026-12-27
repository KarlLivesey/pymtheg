// SPDX-License-Identifier: MIT
// How the parts of a question are said.
import type { AnsweredQuestion } from "../../../src/architecture/questions-change";
import type {
  QuestionDetail,
  QuestionRow,
} from "../../../src/architecture/questions-read";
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

/** What became of an answer, while it is the last word: nothing once somebody
 * else has answered, it waits for another side, or the plan says something
 * else. */
export function savedWords(
  { turn, isSuggestion, waitsFor, answer }: AnsweredQuestion,
  now: QuestionDetail,
) {
  if (
    now.turnsTotal > turn ||
    (now.turnsTotal === turn && now.waitsFor !== waitsFor)
  )
    return "";
  if (isSuggestion)
    return `Added as a suggestion.${waitsFor ? ` It still waits for ${forWhom(waitsFor)}.` : ""}`;
  if (!answer) return "Answered.";
  return now.turnsTotal === turn && now.answer?.turn !== turn
    ? ""
    : `Decided: ${answer.title}`;
}

/** The line below a question in the list. */
export function rowWords(row: QuestionRow, you: string | null) {
  const { stands, waitsForYou, waitsFor, askedBy, holdsUp } = row;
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
            whoAsks(askedBy, you),
            !waitsForYou && waitsFor && `waits for ${forWhom(waitsFor)}`,
            held,
          ];
  return parts.filter(Boolean).join(" · ");
}
