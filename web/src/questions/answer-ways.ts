// SPDX-License-Identifier: MIT
// What can be done with the words in the field: the first way, which Ctrl/⌘
// Enter takes too, and one beside it. A text keeps the way it was begun for,
// whatever comes in meanwhile: another one is for the person to press.
import type { QuestionPage } from "../../../src/studio/questions-protocol";
import type { BegunAs } from "./answer-drafts";
import { askBackWords } from "./question-words";

export interface Way {
  label: string;
  does: "answer" | "remark" | "asks-back";
}

/** What a text begun now is for. */
export const begunNow = (detail: QuestionPage, isRemark: boolean): BegunAs =>
  isRemark
    ? "remark"
    : detail.waitsForYou && detail.askedBack
      ? "reply"
      : detail.youDecide
        ? "decision"
        : "suggestion";

export function waysOf(
  detail: QuestionPage,
  begun: BegunAs,
): [first: Way, beside?: Way] {
  const { waitsFor, waitsForYou, askedBack, youDecide, resolved } = detail;
  const answer: Way = {
      // One that stands makes room for it: the button says so.
      label:
        detail.answer && detail.stands === "answered" && youDecide
          ? "Put mine in its place"
          : youDecide
            ? "Decide"
            : "Answer",
      does: "answer",
    },
    reply: Way = { label: "Reply", does: "remark" },
    remark: Way = { label: "Add a remark", does: "remark" },
    askBack: Way = { label: askBackWords(detail), does: "asks-back" };
  if (begun === "remark")
    return waitsFor && resolved?.isClaim
      ? [{ label: "Write back", does: "remark" }]
      : [{ label: "Add", does: "remark" }, askBack];
  if (begun === "reply")
    return [reply, youDecide || !waitsForYou ? answer : askBack];
  // What was to be a suggestion decides by a press on Decide alone.
  if (begun === "suggestion" && youDecide) return [remark, answer];
  if (waitsForYou && askedBack) return [answer, reply];
  return [answer, waitsForYou || !waitsFor ? askBack : remark];
}
