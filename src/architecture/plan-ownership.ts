// SPDX-License-Identifier: MIT
/** The code a linked symbol stands for in plan versions: the symbol, the
 * members the graph's ownership links give it, and everything nested in
 * those by source range.
 *
 * Ownership links are the language-independent pair the graph already uses
 * for members (see `command-possible.ts`): a `receiver` link from a member to
 * the type that holds it (a Go method), and a `contains` link from a holder
 * to a member. Only resolved links count; nothing is inferred from names. */
import * as graphStore from "../graph/store.js";
import type { SqliteGraphStore as GraphStore } from "../graph/store.js";
import type { GraphLink, GraphSymbol } from "../graph/types.js";

const resolvedTargets = (link: GraphLink) =>
  link.resolution !== "resolved"
    ? []
    : link.targetId
      ? [link.targetId]
      : link.candidates.map((c) => c.id);

/** Members held through ownership links, excluding the symbol itself. */
export function ownedMembers(
  graph: GraphStore,
  symbol: GraphSymbol,
): GraphSymbol[] {
  const ids = new Set<string>();
  for (const link of graphStore.incoming(graph, symbol.id, "receiver"))
    if (link.sourceId && resolvedTargets(link).includes(symbol.id))
      ids.add(link.sourceId);
  for (const link of graphStore.outgoing(graph, symbol.id, "contains"))
    for (const id of resolvedTargets(link)) ids.add(id);
  ids.delete(symbol.id);
  return [...ids]
    .map((id) => graphStore.getSymbol(graph, id))
    .filter((s): s is GraphSymbol => !!s);
}

/** The symbol and its members, each with every symbol nested in it. */
export function ownedSymbols(
  graph: GraphStore,
  symbol: GraphSymbol,
): GraphSymbol[] {
  const owned = new Map<string, GraphSymbol>();
  for (const base of [symbol, ...ownedMembers(graph, symbol)])
    for (const s of graphStore.findSymbols(graph, { file: base.file }))
      if (s.range.start >= base.range.start && s.range.end <= base.range.end)
        owned.set(s.id, s);
  return [...owned.values()];
}
