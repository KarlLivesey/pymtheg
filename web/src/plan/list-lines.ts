// SPDX-License-Identifier: MIT
// Where each row of the plan's list is, with the names of its groups between
// them: rows have one height and names another, so that any row has its place
// without being drawn.
import type { PlanSection } from "../../../src/shared/plan-list";

export interface ListLines {
  /** Of a row. */
  height: number;
  /** All of it. */
  whole: number;
  /** Where a row begins, from the top of the list. */
  topOf: (row: number) => number;
  /** The same, but with the name of its group, where it is the first there. */
  startOf: (row: number) => number;
  /** The row at that place; of a group's name the first below it. */
  rowAt: (top: number) => number;
  /** The groups with a row among these, each with where its name is. */
  names: (from: number, to: number) => NamedGroup[];
}
export interface NamedGroup {
  group: PlanSection;
  top: number;
  height: number;
  /** Its first row. */
  first: number;
}

export function listLines(
  total: number,
  height: number,
  groups: readonly PlanSection[] | undefined,
): ListLines {
  const nameHeight = Math.max(54, height);
  const names: NamedGroup[] = [];
  let first = 0;
  for (const group of groups ?? []) {
    names.push({
      group,
      first,
      height: nameHeight,
      top: first * height + names.length * nameHeight,
    });
    first += group.rows;
  }
  /** How many names stand above a row. */
  const above = (row: number) => {
    let low = 0,
      high = names.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (names[middle]!.first <= row) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const topOf = (row: number) => row * height + above(row) * nameHeight;
  return {
    height,
    whole: total * height + names.length * nameHeight,
    topOf,
    startOf: (row) =>
      names[above(row) - 1]?.first === row
        ? topOf(row) - nameHeight
        : topOf(row),
    rowAt: (top) => {
      let low = 0,
        high = names.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (names[middle]!.top <= top) low = middle + 1;
        else high = middle;
      }
      const last = names[low - 1];
      return last
        ? Math.max(
            last.first,
            last.first + Math.floor((top - last.top - nameHeight) / height),
          )
        : Math.floor(top / height);
    },
    names: (from, to) =>
      names.filter(
        ({ first: begins, group }) =>
          begins <= to && begins + group.rows > from,
      ),
  };
}
