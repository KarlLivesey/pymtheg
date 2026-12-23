// SPDX-License-Identifier: MIT
import type { SqliteGraphStore } from "./store.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import {
  queryResult,
  type QueryResult,
  type QueryView,
} from "./command-queries-view.js";
import * as graphStore from "./store.js";

/** A route search reads up to this many call links and reaches up to this
 * many symbols whatever the result limit, so a small page limit does not
 * hide a short route through a function with many calls. */
export const ROUTE_SEARCH_BOUND = 1000;

/** A call path from `start` to `target` over definite calls (a call
 * resolved to several targets reaches each of them), with a separately
 * bounded reverse walk for possible callers. */
export function pathQuery(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol,
  target: GraphSymbol,
  depth: number,
  limit: number,
): QueryResult {
  const {
    symbol,
    links,
    classCounts,
    displayPossible,
    possibleFrontier,
    possibleLinks,
  } = view;
  const maxNodes = limit;
  const search: RouteSearch = {
    observed: new Map(),
    visited: new Set([start.id]),
    truncated: false,
  };
  const bound = Math.max(limit, ROUTE_SEARCH_BOUND);
  const path = callRoute(store, search, start.id, target.id, depth, bound);
  const { observed, visited: allVisited } = search;
  let truncated = search.truncated || observed.size > limit;
  // A separate reverse walk exposes unresolved suggestions, never relabels them
  // as definite paths. It has its own explicitly reported budget.
  const possibleReports = [];
  const reported = new Set<string>();
  const reverseQueue = [
    {
      id: target.id,
      ids: [target.id],
      edges: [] as { link: GraphLink; unresolved: boolean }[],
      unresolved: false,
    },
  ];
  const reverseVisited = new Set([target.id]);
  const reverseStates = new Set([`${target.id}:false`]);
  let possiblePath: (typeof reverseQueue)[number] | null = null;
  let possibleTruncated = false;
  let reverseEdges = 0;
  // Calls that reach the target, or its callers, for certain.
  const certain = new Set((path?.edges ?? []).map((link) => link.id));
  for (let cursor = 0; cursor < reverseQueue.length; cursor++) {
    const current = reverseQueue[cursor]!;
    const at = symbol(current.id)!;
    const possible = possibleFrontier(reverseQueue, cursor);
    const incoming = graphStore.callLinks(
      store,
      current.id,
      "incoming",
      limit + 1,
    );
    const page = incoming.slice(0, limit);
    for (const link of page) certain.add(link.id);
    if (!reported.has(current.id)) {
      reported.add(current.id);
      possibleReports.push({
        symbol: at,
        distance: current.edges.length,
        links: displayPossible(possible.items),
        classCounts: classCounts(page, possible.count),
        truncated: possible.truncated,
      });
    }
    if (possible.truncated) possibleTruncated = true;
    if (current.id === start.id && current.unresolved && !possiblePath)
      possiblePath = current;
    if (incoming.length > limit) possibleTruncated = true;
    const steps = [
      ...page.map((link) => ({ link, unresolved: false })),
      ...possible.items.map((item) => ({ link: item.link, unresolved: true })),
    ];
    if (current.edges.length === depth) {
      if (steps.length) possibleTruncated = true;
      continue;
    }
    for (const step of steps) {
      if (reverseEdges >= limit) {
        possibleTruncated = true;
        break;
      }
      reverseEdges++;
      const id = step.link.sourceId;
      const unresolved = current.unresolved || step.unresolved;
      const state = `${id}:${unresolved}`;
      if (!id || !symbol(id) || reverseStates.has(state)) continue;
      if (!reverseVisited.has(id) && reverseVisited.size >= maxNodes) {
        possibleTruncated = true;
        continue;
      }
      reverseVisited.add(id);
      reverseStates.add(state);
      reverseQueue.push({
        id,
        ids: [id, ...current.ids],
        edges: [step, ...current.edges],
        unresolved,
      });
    }
  }
  truncated ||= possibleTruncated;
  // A call only possible towards the target is not counted as definite too.
  const suggested = new Set(
    possibleReports
      .flatMap((report) => report.links.map((link) => link.id))
      .filter((id) => !certain.has(id)),
  );

  return queryResult(
    {
      hasPossibleCallers: possibleReports.some((item) => item.links.length > 0),
      possibleCallers: possibleReports,
      classCounts: classCounts(
        [...observed.values()].filter((link) => !suggested.has(link.id)),
        suggested.size,
      ),
      possiblePath: possiblePath
        ? {
            certainty: "unresolved",
            symbols: possiblePath.ids.map(symbol),
            links: possiblePath.edges.flatMap(({ link, unresolved }) =>
              (unresolved ? possibleLinks : links)([link]),
            ),
          }
        : null,
      possibleBounds: {
        maxPossibleLinks: limit,
        depth,
        maxNodes,
        maxEdges: limit,
        visited: reverseVisited.size,
        truncated: possibleTruncated,
      },
      from: start,
      to: target,
      found: path !== null,
      ...(!path && search.incomplete && { searchIncomplete: true }),
      certainty: path?.certainty ?? null,
      symbols: path?.ids.map(symbol) ?? [],
      links: links(path?.edges ?? []),
      observedLinks: [...observed.values()]
        .slice(0, limit)
        .flatMap((link) =>
          (suggested.has(link.id) ? possibleLinks : links)([link]),
        ),
      depth,
      maxNodes: bound,
      maxEdges: bound,
      visited: allVisited.size,
    },
    truncated,
    path ? "ok" : "bounded",
  );
}

/** What one or more route searches from the same start have seen: the call
 * links read (at most `limit`), the symbols reached (at most `limit`) and
 * whether either bound or the depth cut a search short. */
export interface RouteSearch {
  observed: Map<string, GraphLink>;
  visited: Set<string>;
  truncated: boolean;
  /** A link or symbol limit skipped work within the requested depth. */
  incomplete?: true;
}
/** The shortest call route from `startId` to `targetId` within `depth`
 * calls, each step a resolved call (to its target, or to each target of a
 * call resolved to several). */
export function callRoute(
  store: SqliteGraphStore,
  search: RouteSearch,
  startId: string,
  targetId: string,
  depth: number,
  limit: number,
  mode: "report" | "route-only" = "report",
) {
  const routeOnly = mode === "route-only";
  const calls = routeOnly ? "first-per-target" : "outgoing";
  const queue = [
    {
      id: startId,
      ids: [startId],
      edges: [] as GraphLink[],
      certainty: "definite",
    },
  ];
  const visited = new Set([startId]);
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const current = queue[cursor]!;
    if (current.id === targetId) {
      return current;
    }
    // Reports include the calls at the depth boundary. A route cannot
    // follow them, and breadth-first order puts all shallower nodes first.
    if (routeOnly && current.edges.length === depth) break;
    const outgoing = graphStore.callLinks(store, current.id, calls, limit + 1);
    if (outgoing.length > limit) search.truncated = true;
    for (const link of outgoing.slice(0, limit)) {
      if (!search.observed.has(link.id) && search.observed.size >= limit) {
        search.truncated = true;
        continue;
      }
      search.observed.set(link.id, link);
    }
    if (current.edges.length === depth) {
      if (outgoing.length) search.truncated = true;
      continue;
    }
    if (outgoing.length > limit) search.incomplete = true;
    for (const link of outgoing.slice(0, limit)) {
      if (!search.observed.has(link.id)) {
        search.incomplete = true;
        continue;
      }
      const endpoints = link.targetId
        ? [link.targetId]
        : link.candidates.map((item) => item.id);
      for (const endpoint of endpoints) {
        if (visited.has(endpoint)) continue;
        if (!search.visited.has(endpoint) && search.visited.size >= limit) {
          search.truncated = true;
          search.incomplete = true;
          continue;
        }
        visited.add(endpoint);
        search.visited.add(endpoint);
        const next = {
          id: endpoint,
          ids: [...current.ids, endpoint],
          edges: [...current.edges, link],
          certainty: "definite",
        };
        // The first visit fixes the shortest route, including tie order.
        if (routeOnly && endpoint === targetId) return next;
        queue.push(next);
      }
    }
  }
  return null;
}
