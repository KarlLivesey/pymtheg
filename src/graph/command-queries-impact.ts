// SPDX-License-Identifier: MIT
import type { SqliteGraphStore } from "./store.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import {
  queryResult,
  type QueryResult,
  type QueryView,
} from "./command-queries-view.js";
import * as graphStore from "./store.js";

// Bounded breadth-first traversal. Keep shortest distance independent of
// strongest route certainty: a longer definite route must not raise distance.
/** Callers that may be affected by a change to `start`, up to `depth` steps. */
export function impactQuery(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol,
  depth: number,
  limit: number,
  includePossible: boolean,
): QueryResult {
  const {
    symbol,
    links,
    classCounts,
    displayPossible,
    possibleCache,
    possibleFrontier,
  } = view;
  const maxNodes = limit;
  type Certainty = "definite" | "candidate" | "unresolved";
  const strength = { definite: 2, candidate: 1, unresolved: 0 };
  const visited = new Map<
    string,
    { symbol: GraphSymbol; certainty: Certainty; distance: number }
  >();
  visited.set(start.id, {
    symbol: start,
    certainty: "definite",
    distance: 0,
  });
  let frontier: { id: string; certainty: Certainty; distance: number }[] = [
    { id: start.id, certainty: "definite", distance: 0 },
  ];
  const seenRoutes = new Map<string, number>([[`${start.id}:definite`, 0]]);
  const edges = new Map<string, GraphLink>();
  const reports = new Map<
    string,
    {
      symbol: GraphSymbol;
      distance: number;
      links: ReturnType<typeof displayPossible>;
      classCounts: ReturnType<typeof classCounts>;
      truncated: boolean;
    }
  >();
  let truncated = false;
  for (let level = 0; level <= depth && frontier.length; level++) {
    const next: typeof frontier = [];
    for (const current of frontier) {
      const target = symbol(current.id)!;
      const incident = graphStore.callLinks(
        store,
        current.id,
        "incoming",
        limit + 1,
      );
      const priorReport = reports.get(current.id);
      const possible = priorReport
        ? {
            items: (possibleCache.get(current.id) ?? []).slice(
              0,
              priorReport.links.length,
            ),
            count: priorReport.classCounts.unresolved,
            truncated: priorReport.truncated,
          }
        : possibleFrontier(target);
      reports.set(current.id, {
        symbol: target,
        distance: visited.get(current.id)!.distance,
        links: displayPossible(possible.items),
        classCounts: classCounts(incident.slice(0, limit), possible.count),
        truncated: incident.length > limit || possible.truncated,
      });
      if (incident.length > limit || possible.truncated) truncated = true;
      const steps = [
        ...incident.slice(0, limit).map((link) => ({ link, possible: false })),
        ...(includePossible
          ? possible.items.map((item) => ({
              link: item.link,
              possible: true,
            }))
          : []),
      ];
      if (level === depth) {
        if (steps.length) truncated = true;
        continue;
      }
      for (const step of steps) {
        const link = step.link;
        if (!edges.has(link.id) && edges.size >= limit) {
          truncated = true;
          continue;
        }
        edges.set(link.id, link);
        if (!link.sourceId) continue;
        const caller = symbol(link.sourceId);
        if (!caller) continue;
        const certainty: Certainty =
          step.possible || current.certainty === "unresolved"
            ? "unresolved"
            : current.certainty === "definite" && link.targetId === current.id
              ? "definite"
              : "candidate";
        const previous = visited.get(caller.id);
        const distance = current.distance + 1;
        const routeKey = `${caller.id}:${certainty}`;
        if ((seenRoutes.get(routeKey) ?? Infinity) <= distance) continue;
        if (!previous && visited.size >= maxNodes) {
          truncated = true;
          continue;
        }
        visited.set(caller.id, {
          symbol: caller,
          certainty:
            previous && strength[previous.certainty] > strength[certainty]
              ? previous.certainty
              : certainty,
          distance: Math.min(previous?.distance ?? Infinity, distance),
        });
        seenRoutes.set(routeKey, distance);
        // Propagate the actual route, never a combined stronger/shorter imaginary route.
        next.push({ id: caller.id, certainty, distance });
      }
    }
    frontier = next;
  }
  return queryResult(
    {
      symbol: start,
      callers: [...visited.values()].filter(
        (item) => item.symbol.id !== start.id,
      ),
      links: links(
        [...edges.values()].filter((link) => link.resolution !== "unresolved"),
      ),
      possibleTraversalLinks: links(
        [...edges.values()].filter((link) => link.resolution === "unresolved"),
      ),
      maxPossibleLinks: limit,
      includePossible,
      possibleCallers: [...reports.values()],
      hasPossibleCallers: [...reports.values()].some(
        (item) => item.links.length > 0,
      ),
      classCounts: classCounts(
        [...edges.values()],
        new Set([...reports.values()].flatMap((r) => r.links.map((l) => l.id)))
          .size,
      ),
      depth,
      maxNodes,
      maxEdges: limit,
      visited: visited.size,
    },
    truncated,
  );
}
