// SPDX-License-Identifier: MIT
import { possibleCalls, type PossibleCall } from "./command-possible.js";
import type { SqliteGraphStore } from "./store.js";
import { graphLocations, locate, type Located } from "./command-locations.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import * as graphStore from "./store.js";

/**
 * Whether a toolchain route decided a link: a parsed link it upgraded,
 * confirmed or verified records `data.toolchain.origin`; an `implements`
 * pair it added records `data.origin` (W3-L).
 */
const decidedByToolchain = (link: GraphLink): boolean => {
  const data = link.data as {
    origin?: string;
    toolchain?: { origin?: string };
    toolchainLibrary?: {
      library?: { ecosystem?: string; unit?: string; symbol?: string };
    };
  } | null;
  const offer = data?.toolchainLibrary?.library;
  const stored = link.libraries?.[0];
  return (
    data?.toolchain?.origin === "toolchain" ||
    data?.origin === "toolchain" ||
    (link.resolution === "library" &&
      stored?.evidence === "toolchain-declaring-path" &&
      offer !== undefined &&
      stored.ecosystem === offer.ecosystem &&
      stored.unit === offer.unit &&
      stored.symbol === offer.symbol)
  );
};

export interface QueryResult {
  status: "ok" | "ambiguous" | "not-found" | "bounded";
  data: Record<string, unknown>;
  truncated: boolean;
}
export const queryResult = (
  data: Record<string, unknown>,
  truncated = false,
  status: QueryResult["status"] = "ok",
): QueryResult => ({ data, truncated, status });

export type QueryView = ReturnType<typeof queryView>;
/** One query's located-symbol cache, link display and possible-call budget. */
export function queryView(store: SqliteGraphStore, limit: number) {
  const locations = graphLocations(store);
  const located = (value: GraphSymbol) => ({
    ...value,
    ...locate(locations, value.file, value.range),
  });
  const cache = new Map<string, (GraphSymbol & Located) | undefined>();
  const symbol = (id: string) => {
    if (!cache.has(id)) {
      const value = graphStore.getSymbol(store, id);
      cache.set(id, value ? located(value) : undefined);
    }
    return cache.get(id) ?? null;
  };
  const links = (items: GraphLink[]) =>
    items.map((link) => ({
      ...link,
      ...locate(locations, link.file, link.range),
      certainty:
        link.resolution === "resolved"
          ? "definite"
          : link.resolution === "library"
            ? "library"
            : link.resolution === "ambiguous"
              ? "candidate-set"
              : "unresolved",
      // Where a toolchain decided the link (W3-L2): `decidedBy`, beside the
      // certainty it has as stored (`origin` is the link's parse/analysis
      // origin). Absent for source-only links.
      ...(decidedByToolchain(link) ? { decidedBy: "toolchain" as const } : {}),
      source: link.sourceId ? symbol(link.sourceId) : null,
      target: link.targetId ? symbol(link.targetId) : null,
      candidates: link.candidates.map((item) => ({
        ...item,
        symbol: symbol(item.id),
      })),
      // A library target is outside this project: never a local symbol.
      ...(link.libraries
        ? {
            libraries: link.libraries.map((item) => ({
              ...item,
              place: "outside-project" as const,
            })),
          }
        : {}),
    }));
  const classCounts = (items: GraphLink[], possible: number) => ({
    definite: items.filter((l) => l.resolution === "resolved").length,
    candidateSet: items.filter((l) => l.resolution === "ambiguous").length,
    unresolved: possible,
  });
  const displayPossible = (items: PossibleCall[]) =>
    items.map((item) => ({
      ...links([item.link])[0]!,
      matchKind: item.matchKind,
    }));
  const possibleCache = new Map<string, PossibleCall[]>();
  let possibleRemaining = limit;
  const possibleFrontier = (target: GraphSymbol) => {
    let found = possibleCache.get(target.id);
    if (!found) {
      found = possibleCalls(store, target, limit + 1);
      possibleCache.set(target.id, found);
    }
    const count = Math.min(found.length, limit);
    const items = found.slice(0, possibleRemaining);
    possibleRemaining -= items.length;
    return { items, count, truncated: found.length > items.length };
  };
  return {
    locations,
    located,
    symbol,
    links,
    classCounts,
    displayPossible,
    possibleCache,
    possibleFrontier,
  };
}
