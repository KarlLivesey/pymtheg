// SPDX-License-Identifier: MIT
// What a record may well be part of, by the lines round its own in the list:
// what these are part of, and those of its own group.
import type { PlanListRow } from "../../../src/shared/plan-list";
import { recordRow } from "../search/found-rows";
import type { Likely } from "../search/RecordField";

const most = 5;
/** How far it looks, above and below. */
const near = 50;
type Named = Pick<PlanListRow, "id" | "name" | "kind">;

export function likelyParents(
  /** The lines of the list as they follow each other. */
  lines: readonly PlanListRow[],
  id: string,
): Likely {
  const at = lines.findIndex((line) => line.id === id),
    own = lines[at];
  if (!own) return [];
  const isOther = ({ id }: Named) =>
    id !== own.parent?.id && id.startsWith("plan:");
  // The nearest first.
  const round = lines
    .slice(Math.max(0, at - near), at + near + 1)
    .map((line, i) => ({
      line,
      away: Math.abs(i - Math.min(at, near)),
    }))
    // In a group it is among those of the group.
    .filter(({ line }) => line !== own && line.group === own.group)
    .toSorted((a, b) => a.away - b.away)
    .map(({ line }) => line);
  const statusOf = new Map(lines.map(({ id, status }) => [id, status]));
  const rowsOf = (records: readonly Named[]) =>
    [
      ...new Map(
        records.filter(isOther).map((record) => [record.id, record]),
      ).values(),
    ]
      .slice(0, most)
      .map((record) =>
        recordRow({
          ...record,
          status: statusOf.get(record.id) ?? "",
          text: "",
        }),
      );
  const wholes = rowsOf(
    round.flatMap(({ parent }) =>
      parent && parent.id !== own.id ? [parent] : [],
    ),
  );
  const known = new Set(wholes.map(({ key }) => key));
  return [
    ["Others here are part of", wholes],
    [
      "In the same group",
      own.group
        ? rowsOf(
            round.filter(
              // What is part of it is none it can be part of.
              ({ parent }) => parent?.id !== own.id,
            ),
          ).filter(({ key }) => !known.has(key))
        : [],
    ],
  ];
}
