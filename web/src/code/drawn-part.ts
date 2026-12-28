// SPDX-License-Identifier: MIT
import type { DrawnEdge, DrawnNode } from "../CodeGraphCanvas";
import { weightOf } from "../code-graph-ties";

/** Boxes that can still be read in one drawing. */
const MOST_DRAWN = 25;
/** The same on a phone. */
const MOST_ON_PHONE = 8;

/** All of a drawing where it can be read, else the chosen one with what goes
 * with it most: on a phone always that. Null where none is chosen. */
export function drawnPart<
  Drawn extends { nodes: DrawnNode[]; edges: DrawnEdge[] },
>(drawn: Drawn, chosen: string | null, onPhone: boolean): Drawn | null {
  if (!onPhone && drawn.nodes.length <= MOST_DRAWN) return drawn;
  if (!drawn.nodes.some(({ id }) => id === chosen)) return null;
  const links = new Map<string, number>();
  for (const edge of drawn.edges) {
    const other =
      edge.from === chosen ? edge.to : edge.to === chosen ? edge.from : null;
    if (other !== null)
      links.set(other, (links.get(other) ?? 0) + weightOf(edge));
  }
  const near = [...links]
    .toSorted(([, a], [, b]) => b - a)
    .slice(0, (onPhone ? MOST_ON_PHONE : MOST_DRAWN) - 1)
    .map(([id]) => id);
  const there = new Set([chosen, ...near]);
  return {
    ...drawn,
    nodes: drawn.nodes.filter(({ id }) => there.has(id)),
    edges: drawn.edges.filter(
      ({ from, to }) => there.has(from) && there.has(to),
    ),
  };
}
