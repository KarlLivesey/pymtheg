// SPDX-License-Identifier: MIT
// `explore`: one bounded answer about a few selected symbols, read from the
// stored graph and its source snapshot: each symbol's source lines, its
// direct callers and callees with their certainty, and the call routes among
// the selected symbols. Nothing is resolved here; links are shown as stored.
import { possibleCallsOf } from "./command-possible.js";
import type { SqliteGraphStore } from "./store.js";
import type { Located } from "./command-locations.js";
import { codeLines, codeRange } from "./symbol-code.js";
import type { GraphSymbol } from "./types.js";
import { callRoute, ROUTE_SEARCH_BOUND } from "./command-queries-path.js";
import {
  queryResult,
  type QueryResult,
  type QueryView,
} from "./command-queries-view.js";
import * as graphStore from "./store.js";

/** At most this many selected symbols are explored. */
export const EXPLORE_SYMBOLS = 8;
/** At most this many source lines are returned for one symbol. */
export const EXPLORE_SOURCE_LINES = 80;
/** Routes are searched between the first this-many explored symbols. */
const ROUTE_SYMBOLS = 5;

export interface ExploreInput {
  input: string;
  matches: (GraphSymbol & Located)[];
  truncated: boolean;
  totalAtLeast: number;
  nearMatches?: unknown[];
}

/** The line an offset is in, of a text split into its lines. */
const lineIn = (lines: readonly string[]) => (offset: number) => {
  let line = 0;
  for (let left = offset; line < lines.length - 1; line++) {
    left -= lines[line]!.length + 1;
    if (left < 0) break;
  }
  return line + 1;
};

export function exploreQuery(
  store: SqliteGraphStore,
  view: QueryView,
  inputs: ExploreInput[],
  depth: number,
  limit: number,
): QueryResult {
  const chosen = new Map<string, GraphSymbol & Located>();
  let truncated = inputs.some((item) => item.truncated);
  for (const item of inputs)
    for (const match of item.matches)
      if (chosen.size < EXPLORE_SYMBOLS) chosen.set(match.id, match);
      else if (!chosen.has(match.id)) truncated = true;
  const texts = new Map<string, string[] | null>();
  const lines = (path: string) => {
    if (!texts.has(path)) {
      const snapshot = graphStore.fileSnapshot(store, path);
      texts.set(path, snapshot ? snapshot.text.split("\n") : null);
    }
    return texts.get(path) ?? null;
  };
  // One scan of the unresolved calls for every explored symbol.
  const possibleOf = possibleCallsOf(store, [...chosen.values()], limit + 1);
  const symbols = [...chosen.values()].map((symbol, index) => {
    const text = lines(symbol.file);
    // From the declaration's doc comment, when its module recorded one.
    const docLines = (symbol.data as { docLines?: unknown } | undefined)
      ?.docLines;
    const code = text && codeLines(symbol, lineIn(text), EXPLORE_SOURCE_LINES);
    // The range of anything else ends on its last line.
    const called = !!code && codeRange(symbol) !== symbol.range;
    const top = called ? code.first : symbol.line;
    const endLine = called ? code.last : symbol.endLine;
    const first =
      typeof docLines === "number" && docLines > 0
        ? Math.max(1, top - docLines)
        : top;
    const last = Math.min(endLine, first + EXPLORE_SOURCE_LINES - 1);
    const callers = graphStore.callLinks(
      store,
      symbol.id,
      "incoming",
      limit + 1,
    );
    const callees = graphStore.callLinks(
      store,
      symbol.id,
      "outgoing",
      limit + 1,
    );
    const possible = possibleOf[index]!;
    if (callers.length > limit || callees.length > limit) truncated = true;
    return {
      symbol,
      source: text
        ? {
            startLine: first,
            endLine: last,
            lines: text
              .slice(first - 1, last)
              .map((line) => line.replace(/\r$/, "")),
            truncated: last < endLine,
          }
        : null,
      callers: view.links(callers.slice(0, limit)),
      callees: view.links(callees.slice(0, limit)),
      callerCounts: {
        definite: graphStore.incomingCallCount(store, symbol.id),
        possible: Math.min(possible.length, limit),
      },
      possibleCallersTruncated: possible.length > limit,
      calleesTruncated: callees.length > limit,
    };
  });
  const routed = [...chosen.values()].slice(0, ROUTE_SYMBOLS);
  const routes = [];
  for (const from of routed)
    for (const to of routed) {
      if (from.id === to.id) continue;
      const search = {
        observed: new Map(),
        visited: new Set([from.id]),
        truncated: false,
      };
      const route = callRoute(
        store,
        search,
        from.id,
        to.id,
        depth,
        Math.max(limit, ROUTE_SEARCH_BOUND),
      );
      if (route)
        routes.push({
          from: from.id,
          to: to.id,
          certainty: route.certainty,
          symbols: route.ids.map(view.symbol),
          links: view.links(route.edges),
        });
    }
  return queryResult(
    {
      inputs,
      explore: {
        symbols,
        routes,
        bounds: {
          maxSymbols: EXPLORE_SYMBOLS,
          maxSourceLines: EXPLORE_SOURCE_LINES,
          routeSymbols: routed.length,
          depth,
          limit,
        },
      },
    },
    truncated,
    chosen.size ? "ok" : "not-found",
  );
}
