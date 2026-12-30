// SPDX-License-Identifier: MIT
// Which records of the map have their names on them. A small plan has all of
// them. In a large one nobody reads them all: there it is what goes with the
// chosen record, and with none chosen those that hold the plan together, as a
// map of a country names its cities.
import type { MapCourse, MapTies } from "../../../src/shared/plan-map";

/** So many names are read at a glance; each slate without one takes the room
 * of a small part of a name. */
const roomForNames = 72;
const partOfName = 0.12;
const namedAtLeast = 24;

export interface Named {
  isAll: boolean;
  has: (id: string) => boolean;
}

/** What a name takes in a line, a little more than it is, with the slate before
 * it; and that slate alone. */
const letter = 7,
  slate = 13,
  beside = 20;

/** Beside what goes with the chosen record: of the rest of a course the first
 * names, as many as one line has room for with a slate for each of the others. */
export function namesInLine(
  /** Those before them in the line, which have their names on them. */
  before: readonly { title: string }[],
  rest: readonly { title: string }[],
  width: number,
): number {
  let left = width;
  for (const { title } of before) {
    const wide = Math.min(300, 50 + title.length * letter) + 4;
    left = (left < wide ? width : left) - wide;
  }
  left -= rest.length * slate;
  const end = rest.findIndex(
    ({ title }) => (left -= beside + title.length * letter) < 0,
  );
  return end < 0 ? rest.length : end;
}

/** The design files are counted by themselves: they are read later than the
 * plan, and nothing of it changes its looks when they come. */
export function namesOn(
  courses: readonly MapCourse[],
  ties: MapTies | undefined,
): Named {
  const isOfFiles = ({ of }: MapCourse) => of === "files";
  const records = namedAmong(
      courses.filter((course) => !isOfFiles(course)),
      ties,
    ),
    files = namedAmong(courses.filter(isOfFiles), ties);
  return {
    isAll: records.isAll,
    has: (id) => records.ids.has(id) || files.ids.has(id),
  };
}

function namedAmong(
  courses: readonly MapCourse[],
  ties: MapTies | undefined,
): { isAll: boolean; ids: ReadonlySet<string> } {
  const total = courses.reduce((n, course) => n + course.total, 0),
    slates = courses.flatMap((course) => course.slates);
  if (total <= roomForNames)
    return { isAll: true, ids: new Set(slates.map(({ id }) => id)) };
  const some = ties
    ? [ties.id, ...ties.ties.map(({ id }) => id)]
    : slates
        .filter(({ ties: n }) => n > 0)
        .toSorted((a, b) => b.ties - a.ties)
        .slice(
          0,
          Math.max(
            namedAtLeast,
            (roomForNames - total * partOfName) / (1 - partOfName),
          ),
        )
        .map(({ id }) => id);
  return { isAll: false, ids: new Set(some) };
}
