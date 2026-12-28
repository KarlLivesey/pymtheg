// SPDX-License-Identifier: MIT
// All that is open of what was said in the design one has open, in the line
// at the bottom: also what has no line any more. It is the way there by the
// keyboard and by a thumb, where a flag beside a line is small.
import type { SaidRow } from "../../../src/architecture/said-about";
import type { SaidPage } from "../../../src/studio/questions-protocol";
import { isCut } from "../../../src/shared/line-words";
import { useRead } from "../home/useRead";
import { Popover } from "../ui/Popover";
import { QuestionSign } from "./QuestionSign";
import { SaidRows } from "./SaidRows";
import { asYou, useYourName } from "./your-name";

const most = 500;
/** What was said in a file, by its path in the project, or in those that a
 * record is linked to; null while nothing is to be read. */
export function useSaidIn(
  of: { file: string } | { links: string } | null,
  round: string,
) {
  const as = asYou(useYourName()),
    asked = of && `${new URLSearchParams(of)}`;
  return useRead<SaidPage>(
    asked && `questions/said?${asked}&limit=${most}${as}`,
    round,
    asked && asked + as,
  ).value;
}
/** Where in a file one is, as the server found it. */
export const whereIn = ({ places = [] }: SaidRow, file: string) =>
  places
    .filter(({ path }) => path === file)
    .map(({ text, line, nowAt }) =>
      text === undefined
        ? "of the whole file"
        : placeWords(text, line === undefined ? (nowAt ?? []) : [line]),
    )
    .join(", ");
/** The words of the lines that one is about. */
export const linesSaidOf = ({ places = [] }: SaidRow): string[] =>
  places.flatMap(({ text }) => (text === undefined ? [] : [text]));

export function SaidInFile({
  said,
  isOpen,
  onOpen,
  linesOf,
  onGo,
}: {
  said: SaidPage;
  isOpen: boolean;
  onOpen: (isOpen: boolean) => void;
  /** The line with its flag, or all that have its words now. */
  linesOf: (question: string, words: string) => readonly number[];
  /** Somebody goes on to a thread. */
  onGo: (line: number | undefined) => void;
}) {
  if (!said.items.length) return null;
  const isYours = said.items.some(({ waitsForYou }) => waitsForYou);
  const where = (row: SaidRow) => {
    const words = linesSaidOf(row);
    return words.length
      ? words
          .map((one) => placeWords(one, linesOf(row.question, one)))
          .join(", ")
      : "of the whole file";
  };
  return (
    <span
      className="said-in-file"
      onClick={({ target }) => {
        const { said: question } = (target as HTMLElement).dataset;
        const row = said.items.find((one) => one.question === question);
        if (!row) return;
        const [words] = linesSaidOf(row),
          lines = words === undefined ? [] : linesOf(row.question, words);
        onGo(lines.length === 1 ? lines[0] : undefined);
      }}
    >
      <Popover
        name="Said in this file"
        isOpen={isOpen}
        onOpen={onOpen}
        label={
          <>
            <QuestionSign isFeedback look={isYours ? "yours" : "others"} />{" "}
            {said.open.toLocaleString("en")} said here
          </>
        }
      >
        <SaidRows rows={said.items} you={said.readAs} where={where} />
      </Popover>
    </span>
  );
}
function placeWords(words: string, lines: readonly number[]) {
  const quoted = `“${words.length > 80 ? `${words.slice(0, 79)}…` : words}”`;
  if (isCut(words)) return `its line is too long to be known again: ${quoted}`;
  if (lines.length === 1) return `line ${lines[0]!.toLocaleString("en")}`;
  return lines.length
    ? `${lines.length} lines have these words now: ${quoted}`
    : `its line is gone: ${quoted}`;
}
