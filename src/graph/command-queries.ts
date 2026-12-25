// SPDX-License-Identifier: MIT
import { possibleCalls } from "./command-possible.js";
import type { SqliteGraphStore } from "./store.js";
import { stdDeclaredBy } from "./languages/go/stdlib.js";
import { impactQuery } from "./command-queries-impact.js";
import { pathQuery } from "./command-queries-path.js";
import { exploreQuery } from "./command-queries-explore.js";
import {
  implementationsQuery,
  referencesQuery,
} from "./command-queries-relations.js";
import { nearMatches, selectSymbols } from "./command-queries-select.js";
import { placedSymbols } from "./symbol-places.js";
import {
  queryResult as result,
  queryView,
  type QueryResult,
} from "./command-queries-view.js";
import * as graphStore from "./store.js";

export type { QueryResult } from "./command-queries-view.js";

/** Callers' possible-caller count is exact up to this many (the CLI's default limit). */
export const CALLER_COUNT_BOUND = 1000;

export type QueryCommand =
  | "search"
  | "symbol"
  | "callers"
  | "callees"
  | "path"
  | "impact"
  | "file"
  | "uses"
  | "explore"
  | "references"
  | "implementations";
/** Queries decode only matching facts and visited endpoints. No full graph snapshot. */
export function queryGraph(
  store: SqliteGraphStore,
  command: QueryCommand,
  args: readonly string[],
  depth: number,
  limit: number,
  caseSensitive = false,
  includePossible = false,
  /** `symbol`: each input's matches, whatever their number. */
  eachInput = false,
): QueryResult {
  const view = queryView(store, limit);
  const { located, links, displayPossible } = view;
  if (command === "search") {
    const text = args[0]!;
    const texts = graphStore.searchSymbols(
      store,
      text,
      limit + 1,
      caseSensitive,
    );
    const found = texts.length ? texts : placedSymbols(store, text, limit);
    return result(
      {
        matches: found.slice(0, limit).map(located),
        limit,
        caseSensitive,
        caseFolding: caseSensitive ? "none" : "ASCII",
      },
      found.length > limit,
    );
  }
  if (command === "file") {
    const path = args[0]!;
    if (
      !path ||
      path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw Error(
        `“${path}” is not a path inside the project. Give it relative to the project root, with “/” between folders, such as “src/main.go”.`,
      );
    const exists = graphStore.hasFile(store, path);
    const symbols = graphStore.symbolsForFile(store, path, limit + 1);
    const found = graphStore.linksForFile(store, path, limit + 1);
    return result(
      {
        path,
        exists,
        symbols: symbols.slice(0, limit).map(located),
        links: links(found.slice(0, limit)),
        limit,
      },
      symbols.length > limit || found.length > limit,
      exists ? "ok" : "not-found",
    );
  }
  if (command === "uses") {
    const [unit, librarySymbol] = args as [string, string | undefined];
    if (!unit || (librarySymbol !== undefined && !librarySymbol))
      throw Error("Expected a library unit and an optional symbol");
    // A Go standard-library member declared by an unexported type (C-17:
    // `testing T.Fatal` is `common.Fatal`): links are stored under that
    // declaring owner, so they are looked up there and the owner is shown.
    const declaredBy =
      // Only where the graph holds Go standard-library targets of that
      // unit: another ecosystem's `testing` is queried as written, and the
      // table is not read.
      librarySymbol === undefined ||
      !graphStore.hasLibraryUnit(store, unit, "go-std")
        ? undefined
        : stdDeclaredBy(unit, librarySymbol);
    const queried = declaredBy ?? { unit, symbol: librarySymbol };
    const found = graphStore.libraryUses(
      store,
      queried.unit,
      queried.symbol,
      limit + 1,
    );
    return result(
      {
        library: {
          unit,
          ...(librarySymbol === undefined ? {} : { symbol: librarySymbol }),
          place: "outside-project",
          ...(declaredBy ? { declaredBy } : {}),
        },
        links: links(found.slice(0, limit)),
        classCounts: {
          library: graphStore.libraryUseCount(
            store,
            queried.unit,
            queried.symbol,
          ),
        },
        limit,
      },
      found.length > limit,
    );
  }
  const inputs = args.map((input) => {
    // Each of several inputs answered alone (`eachInput`, a link batch) is
    // read with a view of its own: what one read of the files is let go
    // before the next, as when each is a command of its own.
    const read = eachInput ? queryView(store, limit) : view;
    const found = selectSymbols(store, read, input, limit);
    return {
      input,
      matches: found.slice(0, limit),
      truncated: found.length > limit,
      totalAtLeast: found.length,
      ...(found.length ? {} : { nearMatches: nearMatches(store, read, input) }),
    };
  });
  // Each input's bound is its own (code-links-select.ts reports it on that
  // input), not the whole answer's.
  if (command === "symbol" && eachInput) return result({ inputs }, false);
  // explore takes every symbol its selectors name, within its own bounds.
  if (command === "explore")
    return exploreQuery(store, view, inputs, depth, limit);
  if (inputs.some((item) => item.matches.length !== 1 || item.truncated))
    return result(
      { inputs },
      inputs.some((item) => item.truncated),
      inputs.some((item) => !item.matches.length) ? "not-found" : "ambiguous",
    );
  const start = inputs[0]!.matches[0]!;
  if (command === "symbol") return result({ symbol: start });
  if (command === "callers" || command === "callees") {
    const found = graphStore.callLinks(
      store,
      start.id,
      command === "callers" ? "incoming" : "callees",
      limit + 1,
    );
    // Callers' class counts are totals whatever the item limit: definite
    // calls are counted exactly (one indexed count query);
    // possible callers, which must be classified one by one, are counted up to
    // countBound (at least the CLI's default limit). countsTruncated means the
    // possible-caller count reached that bound.
    const countBound = Math.max(limit, CALLER_COUNT_BOUND);
    const possible =
      command === "callers" ? possibleCalls(store, start, countBound + 1) : [];
    return result(
      {
        symbol: start,
        links: links(found.slice(0, limit)),
        limit,
        ...(command === "callers"
          ? {
              possibleCallers: displayPossible(possible.slice(0, limit)),
              hasPossibleCallers: possible.length > 0,
              classCounts: {
                definite: graphStore.incomingCallCount(store, start.id),
                unresolved: Math.min(possible.length, countBound),
              },
              countsTruncated: possible.length > countBound,
              countBound,
            }
          : {}),
      },
      found.length > limit || possible.length > limit,
    );
  }
  if (command === "references" || command === "implementations")
    return (command === "references" ? referencesQuery : implementationsQuery)(
      store,
      view,
      start,
      limit,
      Math.max(limit, CALLER_COUNT_BOUND),
    );
  if (command === "impact")
    return impactQuery(store, view, start, depth, limit, includePossible);
  return pathQuery(store, view, start, inputs[1]!.matches[0]!, depth, limit);
}
