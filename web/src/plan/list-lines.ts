// SPDX-License-Identifier: MIT
// Where each row of the plan's list is, with the names of its groups between
// them: rows have one height and names another, so that any row has its place
// without being drawn.
import type { PlanSection } from "../../../src/shared/plan-list";

export interface ListLines {
  /** Of the lowest row. */
  height: number;
  heightOf: (row: number) => number;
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
  /** Its first row, and the height of each of them. */
  first: number;
  each: number;
}

export function listLines(
  total: number,
  height: number,
  groups: readonly PlanSection[] | undefined,
  /** Of the rows of a group, where they are not all alike. */
  heightIn: (group: PlanSection) => number = () => height,
): ListLines {
  const nameHeight = Math.max(54, height);
  const names: NamedGroup[] = [];
  let first = 0,
    top = 0;
  for (const group of groups ?? []) {
    names.push({
      group,
      first,
      each: heightIn(group),
      height: nameHeight,
      top,
    });
    first += group.rows;
    top += nameHeight + group.rows * heightIn(group);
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
  const heightOf = (row: number) => names[above(row) - 1]?.each ?? height;
  const topOf = (row: number) => {
    const name = names[above(row) - 1];
    return name
      ? name.top + nameHeight + (row - name.first) * name.each
      : row * height;
  };
  return {
    height: Math.min(height, ...names.map(({ each }) => each)),
    heightOf,
    whole: names.length ? top + (total - first) * height : total * height,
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
            last.first + Math.floor((top - last.top - nameHeight) / last.each),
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
