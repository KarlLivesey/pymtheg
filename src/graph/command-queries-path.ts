// SPDX-License-Identifier: MIT
import type { SqliteGraphStore } from "./store.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import {
  queryResult,
  type QueryResult,
  type QueryView,
} from "./command-queries-view.js";
import * as graphStore from "./store.js";

/** A call path from `start` to `target`, definite routes before candidate
 * ones, with a separately bounded reverse walk for possible callers. */
export function pathQuery(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol,
  target: GraphSymbol,
  depth: number,
  limit: number,
): QueryResult {
  const { symbol, links, classCounts, displayPossible, possibleFrontier } =
    view;
  const maxNodes = limit;
  const search: RouteSearch = {
    observed: new Map(),
    visited: new Set([start.id]),
    truncated: false,
  };
  const path =
    callRoute(store, search, start.id, target.id, depth, limit, false) ??
    callRoute(store, search, start.id, target.id, depth, limit, true);
  const { observed, visited: allVisited } = search;
  let truncated = search.truncated;
  // A separate reverse walk exposes unresolved suggestions, never relabels them
  // as candidate/definite paths. It has its own explicitly reported budget.
  const possibleReports = [];
  const reversePossible = new Map<
    string,
    ReturnType<QueryView["possibleFrontier"]>
  >();
  const reverseQueue = [
    {
      id: target.id,
      ids: [target.id],
      edges: [] as GraphLink[],
      unresolved: false,
    },
  ];
  const reverseVisited = new Set([target.id]);
  const reverseStates = new Set([`${target.id}:false`]);
  let possiblePath: (typeof reverseQueue)[number] | null = null;
  let possibleTruncated = false;
  let reverseEdges = 0;
  for (let cursor = 0; cursor < reverseQueue.length; cursor++) {
    const current = reverseQueue[cursor]!;
    const at = symbol(current.id)!;
    const priorPossible = reversePossible.get(current.id);
    const possible = priorPossible ?? possibleFrontier(at);
    reversePossible.set(current.id, possible);
    if (!priorPossible)
      possibleReports.push({
        symbol: at,
        distance: current.edges.length,
        links: displayPossible(possible.items),
        classCounts: classCounts(
          graphStore
            .callLinks(store, current.id, "incoming", limit + 1)
            .slice(0, limit),
          possible.count,
        ),
        truncated: possible.truncated,
      });
    if (possible.truncated) possibleTruncated = true;
    if (current.id === start.id && current.unresolved && !possiblePath)
      possiblePath = current;
    const incoming = graphStore.callLinks(
      store,
      current.id,
      "incoming",
      limit + 1,
    );
    if (incoming.length > limit) possibleTruncated = true;
    const steps = [
      ...incoming.slice(0, limit).map((link) => ({ link, unresolved: false })),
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
        edges: [step.link, ...current.edges],
        unresolved,
      });
    }
  }
  truncated ||= possibleTruncated;

  return queryResult(
    {
      hasPossibleCallers: possibleReports.some((item) => item.links.length > 0),
      possibleCallers: possibleReports,
      classCounts: classCounts(
        [...observed.values()],
        new Set(possibleReports.flatMap((r) => r.links.map((l) => l.id))).size,
      ),
      possiblePath: possiblePath
        ? {
            certainty: "unresolved",
            symbols: possiblePath.ids.map(symbol),
            links: links(possiblePath.edges),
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
      certainty: path?.certainty ?? null,
      symbols: path?.ids.map(symbol) ?? [],
      links: links(path?.edges ?? []),
      observedLinks: links([...observed.values()]),
      depth,
      maxNodes,
      maxEdges: limit,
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
}
/** The shortest call route from `startId` to `targetId` within `depth`
 * calls: over definite calls only, or also through candidate-set members.
 * The route is definite only when every step is a definite call. */
export function callRoute(
  store: SqliteGraphStore,
  search: RouteSearch,
  startId: string,
  targetId: string,
  depth: number,
  limit: number,
  allowCandidates: boolean,
) {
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
    const outgoing = graphStore.callLinks(
      store,
      current.id,
      "outgoing",
      limit + 1,
    );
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
    for (const link of outgoing.slice(0, limit)) {
      if (!search.observed.has(link.id)) continue;
      const endpoints = link.targetId
        ? [link.targetId]
        : allowCandidates
          ? link.candidates.map((item) => item.id)
          : [];
      for (const endpoint of endpoints) {
        if (visited.has(endpoint)) continue;
        if (!search.visited.has(endpoint) && search.visited.size >= limit) {
          search.truncated = true;
          continue;
        }
        visited.add(endpoint);
        search.visited.add(endpoint);
        queue.push({
          id: endpoint,
          ids: [...current.ids, endpoint],
          edges: [...current.edges, link],
          certainty:
            current.certainty === "definite" && link.targetId === endpoint
              ? "definite"
              : "candidate",
        });
      }
    }
  }
  return null;
}
