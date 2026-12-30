// SPDX-License-Identifier: MIT
import type { SqliteGraphStore } from "./store.js";
import { RequestError } from "../shared/request-error.js";
import { canSuggestSelector } from "../shared/selector-suggestions.js";
import { lineOffset, lineRange, type Located } from "./command-locations.js";
import type { GraphSymbol } from "./types.js";
import type { QueryView } from "./command-queries-view.js";
import * as graphStore from "./store.js";
import { endsWith, pathParts, placedSymbols } from "./symbol-places.js";

/** Symbols a selector names: a symbol id, a name or recorded identity, a
 * `Type::method` path or a Go `T.M` method (below), a name with the path to
 * it (symbol-places.ts), or a `path:line[:column]` place, innermost
 * declarations first. */
export function selectSymbols(
  store: SqliteGraphStore,
  { locations, located, symbol }: QueryView,
  input: string,
  limit: number,
  /** A name is looked up only in this file or folder ("" is every file). */
  under?: string,
): (GraphSymbol & Located)[] {
  if (/^symbol:[a-f0-9]{64}$/.test(input)) {
    const value = symbol(input);
    return value ? [value] : [];
  }
  const named = graphStore.namedSymbols(store, input, limit + 1, under);
  if (named.length) return named.map(located);
  const pathed = pathSymbols(store, input, limit, under);
  if (pathed.length) return pathed.map(located);
  const methods = receiverMethods(store, input, limit, under);
  if (methods.length) return methods.map(located);
  const placed = placedSymbols(store, input, limit, under);
  if (placed.length) return placed.map(located);
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(input);
  if (!match) return [];
  const path = match[1]!,
    line = Number(match[2]),
    column = match[3] === undefined ? null : Number(match[3]);
  if (
    !Number.isSafeInteger(line) ||
    line < 1 ||
    (column !== null && (!Number.isSafeInteger(column) || column < 1))
  )
    throw new RequestError(
      400,
      "Selector line and column must be positive integers",
    );
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new RequestError(400, "Selector path must be project-relative POSIX");
  const range = lineRange(locations, path, line);
  if (!range) return [];
  const offset =
    column === null ? null : lineOffset(locations, path, line, column);
  if (column !== null && offset === null) return [];
  const found = graphStore.symbolsAt(
    store,
    path,
    offset ?? range.start,
    offset ?? range.end,
    column !== null,
  );
  // A member that no declaration names stands for the line it is written on,
  // where no declaration begins there; any other line is its owner's.
  const onLine = ({ range: { start } }: GraphSymbol) =>
    start >= range.start && start < range.end;
  const unnamed = ({ data }: GraphSymbol) =>
    !!(data as { anonymous?: unknown } | undefined)?.anonymous;
  const declared = found.some((one) => !unnamed(one) && onLine(one));
  const kept = found.filter(
    (one) => !unnamed(one) || (onLine(one) && (column !== null || !declared)),
  );
  // Remove strict containers, keeping equal-range declarations and same-line siblings ambiguous.
  kept.sort(
    (a, b) =>
      b.range.start - a.range.start ||
      a.range.end - b.range.end ||
      (a.id < b.id ? -1 : 1),
  );
  let minimumEnd = Infinity,
    maximumStart = -1;
  const inner: GraphSymbol[] = [];
  for (let i = 0; i < kept.length; ) {
    const value = kept[i]!;
    let end = i + 1;
    while (
      end < kept.length &&
      kept[end]!.range.start === value.range.start &&
      kept[end]!.range.end === value.range.end
    )
      end++;
    if (
      !(
        minimumEnd < value.range.end ||
        (minimumEnd === value.range.end && maximumStart > value.range.start)
      )
    )
      inner.push(...kept.slice(i, end));
    if (value.range.end < minimumEnd) {
      minimumEnd = value.range.end;
      maximumStart = value.range.start;
    } else if (value.range.end === minimumEnd)
      maximumStart = Math.max(maximumStart, value.range.start);
    i = end;
  }
  return inner
    .sort(
      (a, b) =>
        a.range.start - b.range.start ||
        a.range.end - b.range.end ||
        (a.id < b.id ? -1 : 1),
    )
    .slice(0, limit + 1)
    .map(located);
}

/**
 * A `::` path as written in source (`Type::method`, `module::Type::method`)
 * selects the symbols whose recorded identity, read segment by segment
 * without `impl`, generic arguments or a `Trait for` prefix, ends with it:
 * `Counter::sink` selects `impl Counter::sink` and `impl Sink for
 * Counter::sink`, several as an ambiguous list.
 */
function pathSymbols(
  store: SqliteGraphStore,
  input: string,
  limit: number,
  under: string | undefined,
): GraphSymbol[] {
  if (!input.includes("::")) return [];
  const wanted = pathSegments(input);
  if (wanted.length < 2 || wanted.some((part) => !part)) return [];
  // The type's name appears in every identity that can match.
  return graphStore
    .namedSymbolsWith(store, wanted.at(-1)!, wanted.at(-2)!, 10001)
    .filter((s) => {
      if (!isUnder(s, under)) return false;
      const have = pathSegments(s.identity);
      return (
        have.length >= wanted.length &&
        wanted.every(
          (part, i) => have[have.length - wanted.length + i] === part,
        )
      );
    })
    .slice(0, limit + 1);
}

/**
 * `T.M`, the natural spelling of a Go method, selects the method `M` whose
 * receiver is `T` or `*T` (recorded as `(T).M` or `(*T).M`; type parameters
 * on the receiver are ignored). Go allows only one of the two for a name, so
 * each type gives at most one; several types named `T` stay ambiguous.
 */
function receiverMethods(
  store: SqliteGraphStore,
  input: string,
  limit: number,
  under: string | undefined,
): GraphSymbol[] {
  const match = /^([\p{L}_][\p{L}\p{N}_]*)\.([\p{L}_][\p{L}\p{N}_]*)$/u.exec(
    input,
  );
  if (!match) return [];
  const [, type, name] = match as unknown as [string, string, string];
  return graphStore
    .namedSymbolsWith(store, name, type, 10001)
    .filter((s) => {
      if (!isUnder(s, under)) return false;
      const identity = s.identity.replace(/\[[^\]]*\]/g, "");
      return (
        identity === `(${type}).${name}` || identity === `(*${type}).${name}`
      );
    })
    .slice(0, limit + 1);
}

const isUnder = ({ file }: GraphSymbol, under = "") =>
  !under || file === under || file.startsWith(under + "/");

function pathSegments(value: string): string[] {
  let text = value;
  for (let before = ""; before !== text; ) {
    before = text;
    text = text.replace(/<[^<>]*>/g, "");
  }
  return text.split("::").map((segment) =>
    segment
      .trim()
      .replace(/^impl\s+/, "")
      .replace(/^.*\s+for\s+/, "")
      .replace(/[\s&*()]/g, ""),
  );
}

/** Suggestions for a selector that selected nothing, never a selection:
 * symbols whose identity, written without `impl`, generic arguments, a
 * trait-for prefix, receiver punctuation or spaces, ends with the input
 * written the same way; else symbols with the input's last name; else
 * symbols whose name or identity contains that name in any letter case,
 * ranked as `search` ranks them. At most 5. */
export function nearMatches(
  store: SqliteGraphStore,
  { located }: QueryView,
  input: string,
  /** Only in this file or folder, and only what has that very name. */
  under?: string,
): (GraphSymbol & Located)[] {
  if (!canSuggestSelector(input)) return [];
  const wanted = pathParts(input);
  const name = wanted.at(-1);
  if (!name) return [];
  const named = graphStore.namedSymbols(store, name, 1000, under);
  const tail = named.filter((s) => endsWith(pathParts(s.identity), wanted));
  const suggested = tail.length
    ? tail
    : named.length
      ? named
      : under
        ? []
        : graphStore.searchSymbols(store, name, 5);
  return suggested.slice(0, 5).map(located);
}
