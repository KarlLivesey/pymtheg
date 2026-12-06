// SPDX-License-Identifier: MIT
/**
 * Whether the macros of a scope can write an inherent impl for a type. A
 * `macro_rules!` expansion emits only tokens of its transcribers, of its
 * input and of the macros it invokes, and an inherent impl names its type
 * (`impl Name`, or an alias of it). So a readable macro whose tokens hold
 * none of the type's names writes no impl for it; any other macro may.
 */
import type { GraphLink, GraphSymbol } from "../../types.js";
import type { LibraryPath } from "./library.js";
import { crateSource } from "./dependency-source.js";
import {
  sourceMacros,
  sourceMacrosAt,
  type SourceRef,
} from "./library-registry.js";
import { isScopeNeutralMacro } from "./macro-scope.js";
import { libraryOpaque, qualified } from "./resolve-layout.js";
import { definiteMacro, profileOf } from "./resolve-macro-safety.js";
import { scopeMacroTarget, standardScopeMacro } from "./resolve-macro-scope.js";
import { parentScope } from "./resolve-methods.js";
import type { RustResolver } from "./resolve-state.js";
import type { OpaqueOrigin, Place } from "./resolve-types.js";

const MAX_DEPTH = 8;

/**
 * No macro in `scope` or the scopes enclosing it, up to its module, can
 * write an inherent impl named by one of `names`.
 */
export function implScopeClear(
  st: RustResolver,
  loc: Place,
  scope: string,
  names: ReadonlySet<string>,
): boolean {
  for (;;) {
    const key = `${loc.crate.root}|${qualified(st, loc, scope)}`;
    if (libraryOpaque(st, key) && !macrosCannotImplement(st, key, names))
      return false;
    if (!scope || scope === loc.local) return true;
    scope = parentScope(st, scope);
  }
}

function macrosCannotImplement(
  st: RustResolver,
  key: string,
  names: ReadonlySet<string>,
): boolean {
  // Attribute and derive macros, and scopes opaque for reasons without a
  // recorded macro, may write anything.
  if (st.hardOpaqueScopes.has(key) || st.opaqueAttributeStarts.get(key)?.size)
    return false;
  const origins = st.opaqueOrigins.get(key);
  return (
    !!origins?.length &&
    origins.every((o) => !o.attribute && !mayWriteImpl(st, o, names))
  );
}

function mayWriteImpl(
  st: RustResolver,
  origin: OpaqueOrigin,
  names: ReadonlySet<string>,
): boolean {
  const input = origin.input;
  if (!input || input.mayIntroduceUnknownNames) return true;
  if (input.names.some((n) => names.has(n))) return true;
  const site = st.macroSites.get(`${origin.loc.file}|${origin.start}`);
  if (!site) return true;
  const path = site.targetName;
  const local = definiteMacro(st, path, site, origin.loc, origin.scope);
  if (local)
    return checkoutMayWrite(st, local, site, origin, names, new Set(), 0);
  const found: { binding?: LibraryPath } = {};
  const target = scopeMacroTarget(
    st,
    path,
    "bang",
    origin.loc,
    origin.scope,
    site,
    found,
  );
  const source = found.binding?.source;
  if (!target || target === "standard derive" || !source) return true;
  return dependencyMayWrite(
    st,
    source,
    found.binding!.parts,
    site,
    origin,
    names,
    new Set(),
    0,
  );
}

/** A checkout `macro_rules!`, read from its definition. */
function checkoutMayWrite(
  st: RustResolver,
  s: GraphSymbol,
  site: GraphLink,
  origin: OpaqueOrigin,
  names: ReadonlySet<string>,
  seen: Set<string>,
  depth: number,
): boolean {
  if (seen.has(s.id)) return false;
  if (depth > MAX_DEPTH) return true;
  seen.add(s.id);
  const profile = profileOf(st, s);
  const words = profile?.implWords;
  if (!profile?.readable || !words || words.some((w) => names.has(w)))
    return true;
  if (profile.implInputAttributes && origin.input?.attributesMayWrite)
    return true;
  for (const call of nestedCalls(profile.nested, profile.bodyMacros)) {
    if (standardScopeMacro(st, call, site, origin.loc, origin.scope)) continue;
    const inner = definiteMacro(st, call, site, origin.loc, origin.scope, s);
    if (
      !inner ||
      checkoutMayWrite(st, inner, site, origin, names, seen, depth + 1)
    )
      return true;
  }
  return false;
}

/** A dependency's `macro_rules!`, read from its locked source. */
function dependencyMayWrite(
  st: RustResolver,
  ref: SourceRef,
  parts: readonly string[],
  site: GraphLink,
  origin: OpaqueOrigin,
  names: ReadonlySet<string>,
  seen: Set<string>,
  depth: number,
  inside = false,
): boolean {
  if (depth > MAX_DEPTH) return true;
  // A `$crate::` path is read from inside its crate.
  const macros = inside ? sourceMacrosAt(ref, parts) : sourceMacros(ref, parts);
  if (!macros) return true;
  for (const m of macros) {
    if (m.kind === "std") {
      if (!isScopeNeutralMacro(m.path.split("::").at(-1)!)) return true;
      continue;
    }
    const id = `${m.key}!${m.name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const definitions = crateSource(ref.reader, m.key)?.macroProfiles?.get(
      m.name,
    );
    if (!definitions?.length) return true;
    for (const d of definitions) {
      if (!d.implWords || d.implWords.some((w) => names.has(w))) return true;
      if (d.implInputAttributes && origin.input?.attributesMayWrite)
        return true;
      for (const call of nestedCalls(d.nested, d.bodyMacros ?? [])) {
        const segments = call.replace(/^::/, "").split("::");
        if (segments[0] === "$crate") {
          if (
            dependencyMayWrite(
              st,
              { key: m.key, reader: ref.reader },
              segments.slice(1),
              site,
              origin,
              names,
              seen,
              depth + 1,
              true,
            )
          )
            return true;
        } else if (
          !standardScopeMacro(st, call, site, origin.loc, origin.scope)
        )
          return true;
      }
    }
  }
  return false;
}

function nestedCalls(
  nested: readonly string[],
  body: readonly (string | { name: string })[],
): string[] {
  return [
    ...new Set([
      ...nested,
      ...body.map((b) => (typeof b === "string" ? b : b.name)),
    ]),
  ];
}
