// SPDX-License-Identifier: MIT
// The declarations of a file, for whoever stands at a line of it.
import type { NameInFile } from "../../../src/shared/code-file";
import type { PlanVersionItem } from "../../../src/architecture/plan-versions-store";
import { kindFits } from "../../../src/shared/plan-code-kinds";
import type { PlanSlate } from "../../../src/shared/plan-list";
import { plannedNode } from "../code-graph-plan";
import { recordRow, type FoundRow } from "../search/found-rows";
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

/** Where in a line one is; without a column the line as a whole is meant. */
export interface Spot {
  line: number;
  column?: number;
}
/** Which of the names is meant there. In a line where several are declared it is
 * the one whose name or words one is at, or the nearest; in any other line the
 * innermost that has it. */
export function nameAt(
  names: readonly NameInFile[],
  { line, column }: Spot,
): NameInFile | undefined {
  // They come by their place, the outer first.
  const there = names.filter(
      (one) => !one.isInner && one.line <= line && one.endLine >= line,
    ),
    begun = there.filter((one) => one.line === line);
  if (column === undefined) return begun[0] ?? there.at(-1);
  const isNamed = ({ name, named }: NameInFile) =>
    named?.line === line &&
    named.column <= column &&
    column <= named.column + name.length;
  const around = there.findLast(
    (one) =>
      (one.line < line || one.column <= column) &&
      (one.endLine > line || one.endColumn >= column),
  );
  const away = ({ column: at }: NameInFile) => Math.abs(at - column);
  return (
    there.findLast(isNamed) ??
    (around && (around.line === line || around.endLine === line)
      ? around
      : (begun.toSorted((a, b) => away(a) - away(b))[0] ?? around))
  );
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
  /** Where its name is: a decorator may stand above that. */
  const lineOf = ({ named, line }: NameInFile) => named?.line ?? line;
  for (const one of names)
    if (!isMember(one))
      inLine.set(lineOf(one), (inLine.get(lineOf(one)) ?? 0) + 1);
  for (const one of names) {
    const used = isMember(one) ? "" : usedInWords(one),
      { slates = [], total = 0 } = one.records ?? {},
      [first] = slates;
    const line = lineOf(one);
    if (marks.has(line) || (!total && !used)) continue;
    const state = first && stateOf(first),
      slate = state && markOf(state);
    if (state && slate) states.set(slate, state);
    marks.set(line, {
      line,
      id: one.id,
      used,
      ...((inLine.get(line) ?? 0) > 1 ? { name: one.name } : {}),
      ...(slate ? { slate } : {}),
      ...(first ? { title: first.title } : {}),
      ...(first && total > 1
        ? { more: `and ${(total - 1).toLocaleString("en")} more` }
        : {}),
    });
  }
  return { marks: [...marks.values()], states };
}

/** Records that a declaration of this kind may have been built for: those
 * planned here without code yet, then those that other code here is linked with.
 * What is planned as something else goes last. */
export function likelyRecords(
  names: readonly NameInFile[],
  planned: readonly PlanVersionItem[],
  codeKind: string,
): (readonly [title: string, rows: FoundRow[]])[] {
  const others = new Map(
    names.flatMap(({ records }) =>
      (records?.slates ?? []).map((slate) => [slate.id, slate] as const),
    ),
  );
  const isOther = ({ kind }: { kind: string }) =>
    Number(!kindFits(kind, codeKind));
  const groups = [
    {
      title: "Planned here",
      records: planned.map((item) => ({ ...item, id: plannedNode(item) })),
    },
    { title: "Of other code here", records: [...others.values()] },
  ].map(({ title, records }) => ({
    title,
    records: records
      .toSorted((a, b) => isOther(a) - isOther(b))
      .slice(0, LIKELY),
  }));
  const hasNone = ({ records }: (typeof groups)[number]) =>
    Number(records.every(isOther));
  return groups
    .toSorted((a, b) => hasNone(a) - hasNone(b))
    .map(({ title, records }) => [
      title,
      records.map(({ id, title, kind, state }) =>
        recordRow({
          id,
          name: title || id.replace(/^plan:/, ""),
          kind,
          status: state,
          text: "",
        }),
      ),
    ]);
}
const LIKELY = 5;
