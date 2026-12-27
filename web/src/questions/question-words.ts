// SPDX-License-Identifier: MIT
// How the parts of a question are said.
import type { QuestionRow } from "../../../src/architecture/questions-read";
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
