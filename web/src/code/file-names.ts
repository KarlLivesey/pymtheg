// SPDX-License-Identifier: MIT
// The declarations of a file, for whoever stands at a line of it.
import type { NameInFile } from "../../../src/shared/code-file";
import type { FolderRecords } from "../../../src/shared/code-folder";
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

/** What is declared around a line, the innermost. */
export function nameAt(
  names: readonly NameInFile[],
  line: number,
): NameInFile | undefined {
  // They come by their place, the outer first.
  return names.findLast(
    (one) => !one.isInner && one.line <= line && one.endLine >= line,
  );
}

/** The next declaration after a line, or the last before it. */
export function nextName(
  names: readonly NameInFile[],
  from: { id: string } | { line: number },
  by: 1 | -1,
): NameInFile | undefined {
  const all = names.filter((one) => !isMember(one));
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

/** One mark for each line, and the states these are drawn in. */
export function marksOf(names: readonly NameInFile[]): {
  marks: LineMark[];
  states: Map<string, ShownState>;
} {
  const states = new Map<string, ShownState>();
  const lines = new Map<
    number,
    { slates: PlanSlate[]; total: number; used: string }
  >();
  const add = (records: FolderRecords | undefined, one: NameInFile) => {
    const used = isMember(one) ? "" : usedInWords(one);
    if (!records && !used) return;
    const here = lines.get(one.line) ?? { slates: [], total: 0, used: "" };
    lines.set(one.line, here);
    here.slates.push(...(records?.slates ?? []));
    here.total += records?.total ?? 0;
    here.used ||= used;
  };
  for (const one of names) add(one.records, one);
  const marks = [...lines].map(([line, { slates, total, used }]): LineMark => {
    const [first] = slates;
    if (!first) return { line, used };
    const state = stateOf(first),
      slate = markOf(state);
    states.set(slate, state);
    return {
      line,
      used,
      slate,
      title: first.title,
      ...(total > 1
        ? { more: `and ${(total - 1).toLocaleString("en")} more` }
        : {}),
    };
  });
  return { marks, states };
}
