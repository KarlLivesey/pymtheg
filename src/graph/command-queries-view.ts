// SPDX-License-Identifier: MIT
import { LOCAL_CALLS } from "./link-kinds.js";
import { possibleCallsOf, type PossibleCall } from "./command-possible.js";
import type { SqliteGraphStore } from "./store.js";
import { graphLocations, locate, type Located } from "./command-locations.js";
import type { GraphLink, GraphSymbol } from "./types.js";
import * as graphStore from "./store.js";

/**
 * Whether a toolchain route decided a link: a parsed link it upgraded,
 * confirmed or verified records `data.toolchain.origin`; an `implements`
 * pair it added records `data.origin` (W3-L).
 */
const decidedByToolchain = (
  link: Pick<GraphLink, "data" | "resolution" | "libraries">,
): boolean => {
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

/** The project's type whose derive writes the method a call reaches, or the
 * method where the call leads to its type, as no code that was read has it. */
export const generatedMethod = ({ data }: Pick<GraphLink, "data">) => {
  const { toolchainLibrary: offer, toolchain } = (data ?? {}) as {
    toolchainLibrary?: { derivedFor?: string };
    toolchain?: { unwrittenMethod?: string };
  };
  return {
    ...(offer?.derivedFor ? { derivedFor: offer.derivedFor } : {}),
    ...(toolchain?.unwrittenMethod
      ? { unwrittenMethod: toolchain.unwrittenMethod }
      : {}),
  };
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
const POSSIBLE_BATCH_SIZE = 16;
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
  // A call through a local or parameter calls no declaration that is known.
  const targetOf = (link: Omit<GraphLink, "candidates">) => {
    if (link.kind !== LOCAL_CALLS)
      return { target: link.targetId ? symbol(link.targetId) : null };
    const { through = "local" } = link.data as { through?: string };
    const local = { name: link.targetName, through };
    return { targetId: null, target: null, local };
  };
  const links = (items: GraphLink[]) =>
    items.map(({ candidates, ...link }) => ({
      ...link,
      ...locate(locations, link.file, link.range),
      // Resolved: its target, or every target of its set (`targets`).
      certainty:
        link.resolution === "resolved"
          ? "definite"
          : link.resolution === "library"
            ? "library"
            : "unresolved",
      // Where a toolchain decided the link (W3-L2): `decidedBy`, beside the
      // certainty it has as stored (`origin` is the link's parse/analysis
      // origin). Absent for source-only links.
      ...(decidedByToolchain(link) ? { decidedBy: "toolchain" as const } : {}),
      ...generatedMethod(link),
      source: link.sourceId ? symbol(link.sourceId) : null,
      ...targetOf(link),
      targets: candidates.map((item) => ({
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
    unresolved: possible,
  });
  /** Links as the calls they may be: possible, however they are stored (a
   * call of a trait's method is definite to that method only). */
  const possibleLinks = (items: GraphLink[]) =>
    links(items).map((link) => ({ ...link, certainty: "unresolved" }));
  const displayPossible = (items: PossibleCall[]) =>
    items.map((item) => ({
      ...possibleLinks([item.link])[0]!,
      matchKind: item.matchKind,
    }));
  const possibleCache = new Map<
    string,
    { items: PossibleCall[]; count: number; truncated: boolean }
  >();
  let possibleRemaining = limit;
  // Both walks process every queued entry in order. Share a scan across a
  // small batch, spending the suggestion budget once per symbol in that order.
  const possibleFrontier = (
    queue: readonly { id: string }[],
    cursor: number,
  ) => {
    const id = queue[cursor]!.id;
    const cached = possibleCache.get(id);
    if (cached) return cached;
    const ids = new Set(
      queue.slice(cursor, cursor + POSSIBLE_BATCH_SIZE).map((item) => item.id),
    );
    const targets = [...ids]
      .filter((key) => !possibleCache.has(key))
      .map((key) => symbol(key)!);
    const matches = possibleCallsOf(store, targets, limit + 1);
    targets.forEach((target, i) => {
      const found = matches[i]!;
      const items = found.slice(0, possibleRemaining);
      possibleRemaining -= items.length;
      possibleCache.set(target.id, {
        items,
        count: Math.min(found.length, limit),
        truncated: found.length > items.length,
      });
    });
    return possibleCache.get(id)!;
  };
  return {
    locations,
    located,
    symbol,
    links,
    classCounts,
    displayPossible,
    possibleLinks,
    possibleFrontier,
  };
}
