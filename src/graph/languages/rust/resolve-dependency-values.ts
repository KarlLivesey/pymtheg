// SPDX-License-Identifier: MIT
/**
 * The type of a dependency's const or static used as a value
 * (`pac::RCC.cr()`), from its written type in the crate's own source. The
 * type is read in the crate's terms: primitives and standard prelude types
 * as for a dependency function's return (`callerType`); a plain path to a
 * struct, enum or union without parameters of the same crate is named
 * through the root the caller's own path reached the crate by (`pac::` for
 * `pac::RCC`, so `pac::rcc::Rcc`). Anything else is withheld.
 */
import { crateSource } from "./dependency-source.js";
import { sourceTypeItem, sourceValueType } from "./library-registry.js";
import { compact, withoutLifetimes } from "./resolve-common.js";
import { callerType } from "./resolve-dependency-types.js";
import { find } from "./resolve-find.js";
import type { RustResolver } from "./resolve-state.js";
import { finishType } from "./resolve-std-types.js";
import type { Place, Typing } from "./resolve-types.js";

export function dependencyValueType(
  st: RustResolver,
  path: string,
  loc: Place,
  scope: string,
): Typing | undefined {
  const segments = compact(path).replace(/^::/, "").split("::");
  const previous = st.libraryLookup;
  st.libraryLookup = true;
  let found;
  try {
    found = find(st, compact(path), loc, scope, "value");
  } finally {
    st.libraryLookup = previous;
  }
  const lib = found.library;
  if (
    !found.complete ||
    found.symbols.length ||
    found.failedFiles?.length ||
    lib?.unit.ecosystem !== "cargo" ||
    !lib.source ||
    !lib.parts.length
  )
    return undefined;
  const value = sourceValueType(lib.source, lib.parts);
  if (!value) return undefined;
  const edition = crateSource(lib.source.reader, lib.source.key)?.edition;
  if (!edition) return undefined;
  const written = withoutLifetimes(value.type).trim();
  const reference = /^&\s*(mut\s+)?/.exec(written);
  const inner = reference ? written.slice(reference[0].length).trim() : written;
  let text = callerType(inner, "", "", edition);
  if (!text) {
    // The crate's root as the caller reached it: the written path less the
    // parts it named inside the crate.
    const prefix = segments.slice(0, segments.length - lib.parts.length);
    const named = segments.slice(prefix.length);
    if (
      !prefix.length ||
      named.length !== lib.parts.length ||
      named.some((s, i) => s !== lib.parts[i])
    )
      return undefined;
    const item = sourceTypeItem(lib.source, value.place, inner);
    if (!item || item.key !== lib.source.key) return undefined;
    text = [
      ...prefix,
      ...(item.module ? item.module.split("::") : []),
      item.name,
    ].join("::");
  }
  const typed = finishType(
    st,
    reference ? `&${reference[1] ? "mut " : ""}${text}` : text,
    { loc, scope, generics: "" },
  );
  // A static is a place, mutable only when written `static mut`; a const
  // is a fresh temporary.
  if ("text" in typed && typed.borrow === "owned")
    typed.mutable = !value.static || value.mutable;
  return typed;
}
