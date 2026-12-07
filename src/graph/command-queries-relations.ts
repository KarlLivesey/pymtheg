// SPDX-License-Identifier: MIT
// `references` and `implementations`: the stored links to one symbol, read
// as they are. Like `callers`, definite links come first and unresolved
// links that may be the symbol's are listed apart, never as definite.
import { possibleCallsOf } from "./command-possible.js";
import type { Located } from "./command-locations.js";
import type { SqliteGraphStore } from "./store.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import {
  queryResult as result,
  type QueryResult,
  type QueryView,
} from "./command-queries-view.js";
import * as graphStore from "./store.js";

/** The link kinds that make one type implement or extend another. */
const RELATIONS = ["implements", "extends"] as const;

/** The unresolved links of `kinds` that may be `start`'s, counted up to
 * `countBound`, as callers counts its possible callers. */
function possibleOf(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol,
  limit: number,
  countBound: number,
  kinds: readonly string[] | undefined,
) {
  const possible = possibleCallsOf(store, [start], countBound + 1, kinds)[0]!;
  return {
    possible,
    data: {
      possibleCallers: view.displayPossible(possible.slice(0, limit)),
      hasPossibleCallers: possible.length > 0,
      countsTruncated: possible.length > countBound,
      countBound,
    },
  };
}

/** Every link to `start`, of any kind, then the unresolved links of any
 * kind that may name it. */
export function referencesQuery(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol & Located,
  limit: number,
  countBound: number,
): QueryResult {
  const found = graphStore.incomingLinks(store, start.id, undefined, limit + 1);
  const kindCounts = graphStore.incomingLinkCounts(store, start.id);
  const { possible, data } = possibleOf(
    store,
    view,
    start,
    limit,
    countBound,
    undefined,
  );
  return result(
    {
      symbol: start,
      links: view.links(found.slice(0, limit)),
      limit,
      ...data,
      classCounts: {
        definite: Object.values(kindCounts).reduce((a, b) => a + b, 0),
        unresolved: Math.min(possible.length, countBound),
      },
      kindCounts,
    },
    found.length > limit || possible.length > limit,
  );
}

/**
 * The types that implement or extend `start` (its `implements` and
 * `extends` links), and, when `start` is a member, the members of the same
 * name in the types that implement or extend the type holding it: its
 * overriding members, as certain as the link that relates the two types.
 */
export function implementationsQuery(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol & Located,
  limit: number,
  countBound: number,
): QueryResult {
  const found = graphStore.incomingLinks(store, start.id, RELATIONS, limit + 1);
  const kindCounts = graphStore.incomingLinkCounts(store, start.id, RELATIONS);
  const { possible, data } = possibleOf(
    store,
    view,
    start,
    limit,
    countBound,
    RELATIONS,
  );
  // The type holding a member: its container, or a method's receiver type.
  const holders = new Set(
    [
      ...graphStore
        .incoming(store, start.id, "contains")
        .map((link) => link.sourceId),
      ...graphStore
        .outgoing(store, start.id, "receiver")
        .map((link) => link.targetId),
    ].filter((id): id is string => !!id),
  );
  // A type's members: what it contains, and the methods whose receiver it is.
  const membersNamed = (type: string, name: string) =>
    [
      ...graphStore
        .outgoing(store, type, "contains")
        .map((link) => link.targetId),
      ...graphStore
        .incoming(store, type, "receiver")
        .map((link) => link.sourceId),
    ]
      .filter((id): id is string => !!id && id !== start.id)
      .map((id) => graphStore.getSymbol(store, id))
      .filter((member): member is GraphSymbol => member?.name === name);
  const overrides: { symbol: unknown; via: unknown }[] = [];
  let overridesTruncated = false;
  const relate = (relation: GraphLink) => {
    if (!relation.sourceId) return;
    for (const member of new Set(membersNamed(relation.sourceId, start.name))) {
      if (overrides.length >= limit) {
        overridesTruncated = true;
        return;
      }
      overrides.push({
        symbol: view.symbol(member.id),
        via: view.links([relation])[0],
      });
    }
  };
  for (const holder of holders) {
    const type = graphStore.getSymbol(store, holder);
    if (!type) continue;
    // Possible relations give possible overrides, shown with their link.
    const relations = [
      ...graphStore.incomingLinks(store, holder, RELATIONS, limit + 1),
      ...possibleCallsOf(store, [type], limit + 1, RELATIONS)[0]!.map(
        (item) => item.link,
      ),
    ];
    if (relations.length > limit) overridesTruncated = true;
    for (const relation of relations.slice(0, limit)) relate(relation);
  }
  return result(
    {
      symbol: start,
      links: view.links(found.slice(0, limit)),
      overrides,
      limit,
      ...data,
      classCounts: {
        definite: Object.values(kindCounts).reduce((a, b) => a + b, 0),
        unresolved: Math.min(possible.length, countBound),
      },
      kindCounts,
    },
    found.length > limit || possible.length > limit || overridesTruncated,
  );
}
