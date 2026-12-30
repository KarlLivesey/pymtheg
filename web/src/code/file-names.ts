// SPDX-License-Identifier: MIT
// The declarations of a file, for whoever stands at a line of it.
import type { NameInFile } from "../../../src/shared/code-file";
import type { PlanSlate } from "../../../src/shared/plan-list";
import { drifted, shownItemState, type ShownState } from "../ui/state";
import { usedInWords } from "./file-words";
import type { LineMark } from "./text-marks";

/** What a type holds: one finds these at their lines, and passes them by when
 * going from one declaration to the next. */
const members = new Set([
  "property",
  "field",
  "variant",
  "getter",
  "setter",
  "parameter",
  "variable",
]);
const isMember = ({ kind, isInner, holder }: NameInFile) =>
  !!isInner || (holder !== null && members.has(kind));

/** Where in a line one is, with the words of the line; without a column the
 * line as a whole is meant. */
export interface Spot {
  line: number;
  column?: number;
  text?: string;
}
/** Which of the names is meant there. In a line where several are declared it is
 * the one whose name or words one is at, or the nearest; in any other line the
 * innermost that has it. */
export function nameAt(
  names: readonly NameInFile[],
  { line, column, text = "" }: Spot,
): NameInFile | undefined {
  // They come by their place, the outer first.
  const there = names.filter(
      (one) => !one.isInner && one.line <= line && one.endLine >= line,
    ),
    begun = there.filter((one) => one.line === line);
  if (column === undefined) return begun[0] ?? there.at(-1);
  const isNamed = (one: NameInFile) => {
    const at = placeOfName(one, line, text);
    return at !== null && at <= column && column <= at + one.name.length;
  };
  const around = there.findLast(
    (one) =>
      (one.line < line || one.column <= column) &&
      (one.endLine > line || one.endColumn >= column),
  );
  const away = ({ column: at }: NameInFile) => Math.abs(at - column);
  return (
    begun.findLast(isNamed) ??
    (around && (around.line === line || around.endLine === line)
      ? around
      : (begun.toSorted((a, b) => away(a) - away(b))[0] ?? around))
  );
}
/** What is declared, and between which places. */
export type Named = Pick<
  NameInFile,
  "name" | "line" | "endLine" | "column" | "endColumn"
>;
/** Where in a line of its text a declaration has its name: the first place
 * between its beginning and its end where that stands by itself. The same words
 * before or after it are of something else. An empty name, as of the key `""`,
 * stands nowhere. */
export function placeOfName(
  one: Named,
  line: number,
  text: string,
): number | null {
  const { name } = one;
  if (!name || line < one.line || line > one.endLine) return null;
  const from = line === one.line ? one.column : 0,
    to = line === one.endLine ? one.endColumn : text.length;
  const isLetter = (letter: string | undefined) =>
    !!letter && /[\p{L}\p{N}_$]/u.test(letter);
  for (
    let at = text.indexOf(name, from);
    at >= 0 && at + name.length <= to;
    at = text.indexOf(name, at + 1)
  )
    if (!isLetter(text[at - 1]) && !isLetter(text[at + name.length])) return at;
  return null;
}

/** The declaration after this one, or after a line; or the one before. */
export function nextName(
  names: readonly NameInFile[],
  from: { id: string } | { line: number },
  by: 1 | -1,
): NameInFile | undefined {
  const all = names.filter((one) => !isMember(one)),
    at = "id" in from ? all.findIndex(({ id }) => id === from.id) : -1;
  if (at >= 0) return all[at + by];
  const line =
    "line" in from
      ? from.line
      : (names.find(({ id }) => id === from.id)?.line ?? 0);
  return by > 0
    ? all.find((one) => one.line > line)
    : all.findLast((one) => one.line < line);
}

/** What is stronger in the text. */
export const strongNames = (names: readonly NameInFile[]) =>
  names.filter((one) => !isMember(one));

const stateOf = ({ state, kind, drift }: PlanSlate): ShownState => {
  const shown = shownItemState(state, kind);
  return drift ? drifted(shown) : shown;
};
/** The mark of a state by one name. */
const markOf = ({ mark, tone }: ShownState) => `${mark} ${tone}`.trim();

/** One mark for each line, and the states these are drawn in. Where several
 * are declared in a line, it is of the first there is something to say of, with
 * its name. */
export function marksOf(names: readonly NameInFile[]): {
  marks: LineMark[];
  states: Map<string, ShownState>;
} {
  const states = new Map<string, ShownState>(),
    marks = new Map<number, LineMark>(),
    inLine = new Map<number, number>();
  for (const one of names)
    if (!isMember(one)) inLine.set(one.line, (inLine.get(one.line) ?? 0) + 1);
  for (const one of names) {
    const used = isMember(one) ? "" : usedInWords(one),
      { slates = [], total = 0 } = one.records ?? {},
      [first] = slates;
    if (marks.has(one.line) || (!total && !used)) continue;
    const state = first && stateOf(first),
      slate = state && markOf(state);
    if (state && slate) states.set(slate, state);
    marks.set(one.line, {
      line: one.line,
      id: one.id,
      used,
      ...((inLine.get(one.line) ?? 0) > 1 ? { name: one.name } : {}),
      ...(slate ? { slate } : {}),
      ...(first ? { title: first.title } : {}),
      ...(first && total > 1
        ? { more: `and ${(total - 1).toLocaleString("en")} more` }
        : {}),
    });
  }
  return { marks: [...marks.values()], states };
}
