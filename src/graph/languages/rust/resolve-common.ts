// SPDX-License-Identifier: MIT
/** Pure helpers and tables of the Rust resolver that need no resolver state. */
import type { AddedLink, GraphSymbol, Json } from "../../types.js";
import { compact } from "./parse-syntax.js";
import type { Data, Found, Namespace } from "./resolve-types.js";

export { compact };

export const data = (x: { data?: Json }) => (x.data ?? {}) as Data;

export const str = (x: unknown) => (typeof x === "string" ? x : "");

export const identifiers = (s: string): string[] =>
  s.match(/[_\p{ID_Start}][_\p{ID_Continue}]*/gu) ?? [];

// Erasure is ONLY for namespace lookup. Method applicability uses the full type.
export const base = (s: string) =>
  compact(s)
    .replace(/::<[\s\S]*>$/, "")
    .replace(/<[\s\S]*>$/, "");

export const withoutLifetimes = (s: string) =>
  s
    .replace(/\br#/g, "")
    .trim()
    .replace(
      /'[_\p{ID_Start}][_\p{ID_Continue}]*(?![_\p{ID_Continue}'])\s*,?/gu,
      "",
    )
    .replace(/,\s*>/g, ">")
    .replace(/<\s*>/g, "");

/** `std::fmt::Display<X>` → `Display`. */
export const lastSegment = (s: string) =>
  compact(s)
    .replace(/<[\s\S]*$/, "")
    .split("::")
    .at(-1)!;

/** Attributes that cannot add a trait impl to the item they annotate. */
export const inertItemAttributes = new Set([
  "derive",
  "cfg",
  "cfg_attr",
  "doc",
  "allow",
  "warn",
  "deny",
  "forbid",
  "expect",
  "must_use",
  "repr",
  "non_exhaustive",
  "deprecated",
  "automatically_derived",
  "rustfmt",
  "clippy",
  "default",
]);

/** The result without its failed files (each caller records why). */
export const withoutFailedFiles = (found: Found): Found => {
  const rest = { ...found };
  delete rest.failedFiles;
  return rest;
};

/** Symbols by id, at each id's first position, holding its last occurrence. */
export const unique = (ss: readonly GraphSymbol[]) => {
  if (ss.length > 1) {
    const ids = new Set<string>();
    for (const s of ss) {
      if (ids.has(s.id)) return [...new Map(ss.map((s) => [s.id, s])).values()];
      ids.add(s.id);
    }
  }
  return ss.slice();
};

export const emptyLookupList: readonly never[] = Object.freeze([]);

export const accepts = (s: GraphSymbol, ns: Namespace) => {
  if (ns === "any") return true;
  if (data(s).semanticKind === "macro") return ns === "macro" || ns === "value";
  if (data(s).namespaceUnverified && (ns === "macro" || ns === "value"))
    return true;
  if (ns === "macro") return s.kind === "macro";
  if (ns === "importType" && s.kind === "variant") return true;
  if (ns === "type" || ns === "importType")
    return ["module", "struct", "enum", "trait", "type"].includes(s.kind);
  return (
    ["function", "const", "static"].includes(s.kind) ||
    (s.kind === "variant" && data(s).constructorForm !== "named") ||
    (s.kind === "struct" && data(s).constructorForm !== "named")
  );
};

// A proc-macro declaration has one captured function identity, an exported
// macro name, and a function-value facet available only inside its own crate.
export const acceptsAt = (
  s: GraphSymbol,
  ns: Namespace,
  name: string,
  root: string,
  from: string,
) => {
  if (!accepts(s, ns)) return false;
  if (data(s).semanticKind !== "macro") return true;
  const macro = name === str(data(s).exportedMacroName),
    value = root === from && name === s.name;
  return ns === "macro"
    ? macro
    : ns === "value"
      ? value
      : ns === "any"
        ? macro || value
        : false;
};

/**
 * C-36: a derived link as emitted, with its key recorded in its data. The
 * key names the link's origin by stable ids (a link's or a symbol's, never
 * an offset), so it survives an edit that only moves facts, and a stored
 * derived link can be emitted again as it was (moved-facts.ts).
 */
export const keyed =
  (emit: (link: AddedLink) => void) =>
  (link: AddedLink): void =>
    emit({
      ...link,
      data: {
        ...((link.data ?? {}) as Record<string, Json>),
        derivedKey: link.key,
      },
    });
