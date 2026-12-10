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

/** One file's symbols as the graph lists them (by ID), and their places in
 * that list ordered by where each starts. */
interface FileSymbols {
  symbols: GraphSymbol[];
  byStart: number[];
}
const fileSymbols = (symbols: GraphSymbol[]): FileSymbols => ({
  symbols,
  byStart: symbols
    .map((_, i) => i)
    .sort((a, b) => symbols[a]!.range.start - symbols[b]!.range.start),
});

/** The symbols of `file` within `base`'s range, in the graph's order: those
 * starting in it found by a binary search over where they start. */
function nestedIn(file: FileSymbols, base: GraphSymbol): GraphSymbol[] {
  const { symbols, byStart } = file;
  let low = 0,
    high = byStart.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (symbols[byStart[middle]!]!.range.start < base.range.start)
      low = middle + 1;
    else high = middle;
  }
  const found: number[] = [];
  for (let k = low; k < byStart.length; k++) {
    const s = symbols[byStart[k]!]!;
    if (s.range.start > base.range.end) break;
    if (s.range.end <= base.range.end) found.push(byStart[k]!);
  }
  return found.sort((a, b) => a - b).map((i) => symbols[i]!);
}

/** What each of `symbols` owns, by ID: the symbol and its members, each
 * with every symbol nested in it. Worked out a file at a time: the symbols
 * and members are grouped by the file they sit in, and each file's symbols
 * are read and decoded once for all of them, one file's at a time. */
export function ownedSymbolsOf(
  graph: GraphStore,
  symbols: Iterable<GraphSymbol>,
): Map<string, GraphSymbol[]> {
  // Each symbol's ranges: itself, then its members.
  const ranges = new Map<string, GraphSymbol[]>();
  const byFile = new Map<string, Map<string, GraphSymbol>>();
  for (const symbol of symbols) {
    if (ranges.has(symbol.id)) continue;
    const list = [symbol, ...ownedMembers(graph, symbol)];
    ranges.set(symbol.id, list);
    for (const base of list) {
      const inFile = byFile.get(base.file);
      if (inFile) inFile.set(base.id, base);
      else byFile.set(base.file, new Map([[base.id, base]]));
    }
  }
  const nested = new Map<string, GraphSymbol[]>();
  for (const [file, bases] of byFile) {
    const read = fileSymbols(graphStore.findSymbols(graph, { file }));
    for (const base of bases.values())
      nested.set(base.id, nestedIn(read, base));
  }
  const owned = new Map<string, GraphSymbol[]>();
  for (const [id, list] of ranges) {
    const found = new Map<string, GraphSymbol>();
    for (const base of list)
      for (const s of nested.get(base.id)!) found.set(s.id, s);
    owned.set(id, [...found.values()]);
  }
  return owned;
}
