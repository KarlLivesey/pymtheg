// SPDX-License-Identifier: MIT
// What the design files declare, as a course of the map beside the plan's, and
// what each declaration goes with, as the latest check found it.
import type { Report } from "../../../src/reporting/report";
import type { MapCourse, MapTie, MapTies } from "../../../src/shared/plan-map";
import type { SymbolView } from "../../../src/studio/protocol";

export const filesCourse = "files";

type Dependencies = Report["dependencies"];

export function courseOfFiles(
  declared: readonly SymbolView[],
  dependencies: Dependencies,
): MapCourse {
  const ties = new Map<string, Set<string>>();
  const tie = (a: string, b: string) => {
    if (a !== b) ties.set(a, (ties.get(a) ?? new Set()).add(b));
  };
  for (const { from, to } of dependencies) {
    tie(from, to);
    tie(to, from);
  }
  return {
    id: filesCourse,
    of: "files",
    name: "Design files",
    total: declared.length,
    done: 0,
    counts: [],
    slates: declared.map(({ id, name, kind }) => ({
      id,
      title: name,
      kind,
      state: "",
      ties: ties.get(id)?.size ?? 0,
    })),
  };
}

export function tiesOfFile(
  symbol: SymbolView,
  declared: readonly SymbolView[],
  dependencies: Dependencies,
): MapTies {
  const { id } = symbol;
  const needs = new Set<string>(),
    neededBy = new Set<string>();
  for (const { from, to } of dependencies) {
    if (from === to) continue;
    if (from === id) needs.add(to);
    else if (to === id) neededBy.add(from);
  }
  const ties = declared.flatMap((one): MapTie[] => {
    const how = needs.has(one.id)
      ? "needs"
      : neededBy.has(one.id)
        ? "neededBy"
        : undefined;
    return how
      ? [
          {
            id: one.id,
            title: one.name,
            kind: one.kind,
            state: "",
            ties: 0,
            course: filesCourse,
            how,
          },
        ]
      : [];
  });
  const count = (how: MapTie["how"]) =>
    ties.filter((tie) => tie.how === how).length;
  return {
    id,
    title: symbol.name,
    course: filesCourse,
    ties,
    counts: {
      needs: count("needs"),
      neededBy: count("neededBy"),
      linked: 0,
      family: 0,
    },
    courses: [],
  };
}
