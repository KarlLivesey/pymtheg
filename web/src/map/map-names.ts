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

export function namesOn(
  courses: readonly MapCourse[],
  ties: MapTies | undefined,
): Named {
  const total = courses.reduce((n, course) => n + course.total, 0);
  if (total <= roomForNames) return { isAll: true, has: () => true };
  const some = ties
    ? [ties.id, ...ties.ties.map(({ id }) => id)]
    : courses
        .flatMap(({ slates }) => slates)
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
  const named = new Set(some);
  return { isAll: false, has: (id) => named.has(id) };
}
