// SPDX-License-Identifier: MIT
// `references` and `implementations`: the stored links to one symbol, read
// as they are. Like `callers`, definite links come first and unresolved
// links that may be the symbol's are listed apart, never as definite.
import { possibleCallsOf, type PossibleCall } from "./command-possible.js";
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

/** A type reached by the relation closure: how certain its path is, how
 * far it is, and the link that reached it. */
interface Reached {
  symbol: GraphSymbol;
  certainty: "definite" | "unresolved";
  distance: number;
  via: GraphLink;
}

/**
 * Every type that implements or extends one of `roots`, directly or through
 * others (`Final implements Middle`, `Middle extends Base`): the closure of
 * incoming `implements` and `extends` links, cycle-safe. A type reached
 * through definite links only is definite; one an unresolved link (a
 * possible relation, as possible callers are matched) leads to anywhere on
 * its path is possible. At most `limit` types; `truncated` when more.
 */
function relationClosure(
  store: SqliteGraphStore,
  roots: readonly GraphSymbol[],
  limit: number,
) {
  const reached = new Map<string, Reached>();
  const rootIds = new Set(roots.map((root) => root.id));
  const possibleLinks = new Map<string, PossibleCall>();
  const definiteLinks = new Map<string, GraphLink>();
  let truncated = false;
  const walk = (withPossible: boolean) => {
    const queue: { symbol: GraphSymbol; distance: number }[] = [
      ...roots.map((symbol) => ({ symbol, distance: 0 })),
      ...[...reached.values()],
    ];
    const seen = new Set(queue.map((item) => item.symbol.id));
    for (let at = 0; at < queue.length; at++) {
      const { symbol, distance } = queue[at]!;
      const certain =
        rootIds.has(symbol.id) ||
        reached.get(symbol.id)?.certainty === "definite";
      const relations: { link: GraphLink; possible: boolean }[] = graphStore
        .incomingLinks(store, symbol.id, RELATIONS, limit + 1)
        .map((link) => ({ link, possible: false }));
      if (withPossible)
        for (const item of possibleCallsOf(
          store,
          [symbol],
          limit + 1,
          RELATIONS,
        )[0]!) {
          possibleLinks.set(item.link.id, item);
          relations.push({ link: item.link, possible: true });
        }
      if (relations.length > limit) truncated = true;
      for (const { link, possible } of relations) {
        if (!possible) definiteLinks.set(link.id, link);
        const source =
          link.sourceId && graphStore.getSymbol(store, link.sourceId);
        if (!source || rootIds.has(source.id) || seen.has(source.id)) continue;
        if (reached.size >= limit) {
          truncated = true;
          continue;
        }
        seen.add(source.id);
        const next = {
          symbol: source,
          certainty:
            !possible && certain
              ? ("definite" as const)
              : ("unresolved" as const),
          distance: distance + 1,
          via: link,
        };
        reached.set(source.id, next);
        queue.push(next);
      }
    }
  };
  // Definite paths first, so a type with one is definite whatever else
  // reaches it; then the possible relations from every type reached.
  walk(false);
  walk(true);
  return { reached, possibleLinks, definiteLinks, truncated };
}

/**
 * The types that implement or extend `start`, directly or through other
 * types, and, when `start` is a member, the members of the same name in the
 * types that implement or extend the type holding it, directly or not: its
 * overriding members, each as certain as the path to its type.
 */
export function implementationsQuery(
  store: SqliteGraphStore,
  view: QueryView,
  start: GraphSymbol & Located,
  limit: number,
  countBound: number,
): QueryResult {
  const closure = relationClosure(store, [start], limit);
  const implementers = [...closure.reached.values()].sort(
    (a, b) => a.distance - b.distance || (a.symbol.id < b.symbol.id ? -1 : 1),
  );
  // The type holding a member: its container, or a method's receiver type.
  const holders = [
    ...graphStore
      .incoming(store, start.id, "contains")
      .map((link) => link.sourceId),
    ...graphStore
      .outgoing(store, start.id, "receiver")
      .map((link) => link.targetId),
  ]
    .filter((id): id is string => !!id)
    .map((id) => graphStore.getSymbol(store, id))
    .filter((holder): holder is GraphSymbol => !!holder);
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
  const overrides: { symbol: unknown; certainty: string; via: unknown }[] = [];
  let overridesTruncated = false;
  const types = holders.length
    ? relationClosure(store, holders, limit)
    : undefined;
  if (types?.truncated) overridesTruncated = true;
  for (const type of types ? [...types.reached.values()] : [])
    for (const member of new Set(membersNamed(type.symbol.id, start.name))) {
      if (overrides.length >= limit) {
        overridesTruncated = true;
        break;
      }
      overrides.push({
        symbol: view.symbol(member.id),
        certainty: type.certainty,
        via: view.links([type.via])[0],
      });
    }
  const possible = [...closure.possibleLinks.values()];
  const kindCounts: Record<string, number> = {};
  for (const link of closure.definiteLinks.values())
    kindCounts[link.kind] = (kindCounts[link.kind] ?? 0) + 1;
  return result(
    {
      symbol: start,
      links: view.links([...closure.definiteLinks.values()].slice(0, limit)),
      implementers: implementers.slice(0, limit).map((item) => ({
        symbol: view.symbol(item.symbol.id),
        certainty: item.certainty,
        distance: item.distance,
        via: item.via.id,
      })),
      overrides,
      limit,
      possibleCallers: view.displayPossible(possible.slice(0, limit)),
      hasPossibleCallers: possible.length > 0,
      classCounts: {
        definite: implementers.filter((item) => item.certainty === "definite")
          .length,
        unresolved: implementers.filter(
          (item) => item.certainty === "unresolved",
        ).length,
      },
      kindCounts,
      countsTruncated: closure.truncated,
      countBound,
    },
    closure.truncated ||
      closure.definiteLinks.size > limit ||
      possible.length > limit ||
      overridesTruncated,
  );
}
