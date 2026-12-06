// SPDX-License-Identifier: MIT
/** Whether a macro invocation can change the names in scope. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import {
  consumingBuiltins,
  formatStandardMacros,
  type MacroProfile,
  standardFormatName,
} from "./macro-rules.js";
import { standardMacroName } from "./resolve-standard-names.js";
import { implies } from "./resolve-attributes.js";
import { accepts, compact, data, unique } from "./resolve-common.js";
import { readableMacroUseBinds } from "./resolve-exports.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import { findUsePath } from "./resolve-lookup-path.js";
import { conditionsFor } from "./resolve-places.js";
import {
  canonicalSysrootImport,
  standardAvailable,
  standardUnsafe,
} from "./resolve-standard-macros.js";
import type { RustResolver } from "./resolve-state.js";
import { macroLookup, textualMacro } from "./resolve-text-macros.js";
import type { Place } from "./resolve-types.js";

/**
 * A macro exported with `local_inner_macros` resolves every bare nested
 * macro name at its own crate root (`$crate::name`), standard-looking names
 * included. Rather than model that, every proof through such a macro is
 * withheld when it invokes any macro by a bare name: not neutral, not
 * clean, not forwarding (R1-K round 5).
 */
export const profileOf = (
  st: RustResolver,
  s: GraphSymbol,
): MacroProfile | undefined => {
  const profile = data(s).macroProfile as unknown as MacroProfile | undefined;
  if (
    profile &&
    data(s).localInnerMacros &&
    profile.macroHeads.some((h) => h !== "$crate" && h !== "")
  )
    return {
      ...profile,
      neutral: false,
      itemNeutral: false,
      clean: false,
      forwards: null,
      bodyMacros: [],
    };
  return profile;
};

export function definingMacroPlace(
  st: RustResolver,
  symbol: GraphSymbol,
): Place | undefined {
  // A captured definition can be compiled into more than one crate. Its
  // symbol identity does not distinguish those expansions, and the caller
  // may have imported it from another crate.
  const owners = ownerPlace(st, symbol.file, "");
  const owner = owners[0];
  if (
    !owner ||
    owners.some(
      (p) =>
        p.crate.root !== owner.crate.root ||
        p.uncertain ||
        p.directoryUnverified,
    )
  )
    return;
  return owner;
}

/**
 * The one readable workspace `macro_rules!` definition that `name` names at
 * an invocation site, or null. Names in a transcriber resolve at the call
 * site, except `$crate::` paths, which resolve in the defining crate.
 */
export function definiteMacro(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
  from?: GraphSymbol,
): GraphSymbol | null {
  if (name.startsWith("$crate::")) {
    const home = from && definingMacroPlace(st, from);
    if (!home) return null;
    return definiteMacro(
      st,
      "crate::" + name.slice(8),
      site,
      { ...home, conditions: loc.conditions ?? [] },
      "",
    );
  }
  if (name.includes("$")) return null;
  const found = macroLookup(st, name, site, loc, scope);
  const targets = unique(found.symbols);
  if (!found.complete || found.failedFiles?.length || targets.length !== 1)
    return null;
  const s = targets[0]!;
  if (
    s.kind !== "macro" ||
    !data(s).macroRules ||
    itemPresence(st, s).length ||
    !profileOf(st, s)?.readable ||
    conditionsFor(st, s, loc.crate.root).some(
      (c) => !implies(st, loc.conditions ?? [], c),
    )
  )
    return null;
  return s;
}

export const siteLoc = (
  st: RustResolver,
  site: GraphLink,
  loc: Place,
): Place => ({
  ...loc,
  conditions: [
    ...(loc.conditions ?? []),
    ...conditionsFor(st, site, loc.crate.root),
  ],
});

/** A statement-position invocation cannot add items or `let` bindings. */
export function projectNeutral(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
  from?: GraphSymbol,
  seen = new Set<string>(),
  itemsOnly = false,
): boolean {
  if (
    standardMacroName(st, name) &&
    !standardUnsafe(
      st,
      { name, scope, start: site.range.start },
      site.file,
      loc,
    )
  )
    return true;
  // A standard name that a workspace macro rebinds is judged as that macro.
  const s = definiteMacro(st, name, site, loc, scope, from);
  if (!s || seen.has(s.id) || seen.size > 16) return false;
  const profile = profileOf(st, s)!;
  return (
    (itemsOnly ? profile.itemNeutral : profile.neutral) &&
    !(
      profile.scope?.keywordFromInput &&
      (from || data(site).macroInputCanSupplyItemKeyword)
    ) &&
    profile.nested.every((n) =>
      projectNeutral(
        st,
        n,
        site,
        loc,
        scope,
        s,
        new Set([...seen, s.id]),
        itemsOnly,
      ),
    )
  );
}

/**
 * R1-K round 4, the name rule: at one invocation point, `n` (a bare name)
 * is the standard or builtin macro only if nothing else can be bound to it
 * there under macro name lookup, and everything that could matter is read.
 * Fails closed on anything unseen or unenumerable.
 */
export function standardAt(
  st: RustResolver,
  n: string,
  site: GraphLink,
  loc: Place,
  scope: string,
): boolean {
  const file = site.file,
    at = { ...loc, file };
  // Availability (no_std, no_implicit_prelude).
  if (
    standardMacroName(st, n) &&
    !standardAvailable(st, { name: n, scope, start: site.range.start }, at)
  )
    return false;
  if (ownerPlace(st, file, scope).some((p) => p.noImplicitPrelude))
    return false;
  // Proc macros and named or readable `#[macro_use]` imports, anywhere.
  if (st.visibleMacroNames.has(n)) return false;
  // (a) Textual scope: earlier `macro_rules!` here and in enclosing scopes
  // (functions included), inherited from parent files, carried by
  // `#[macro_use] mod`. An unseen entry (failed file) fails closed.
  const textual = textualMacro(st, n, site, at, scope);
  if (textual && (textual.symbols.length || !textual.complete)) return false;
  // `#[macro_use] extern crate`: outside the workspace fails closed; a
  // workspace crate binds the names it exports.
  for (const l of st.externCratesByFile.get(loc.crate.root) ?? [])
    for (const r of (data(l).macroUseRequests ?? []) as {
      names: string[] | null;
      conditions: string[];
    }[]) {
      if (r.names && !r.names.includes(n)) continue;
      if (!possible(st, [...(loc.conditions ?? []), ...r.conditions])) continue;
      if (canonicalSysrootImport(st, l, loc.crate)) continue;
      const manifest = loc.crate.deps.get(l.targetName);
      if (
        !manifest ||
        !st.packages.some((c) => c.kind === "lib" && c.manifest === manifest)
      )
        return false;
      if (
        readableMacroUseBinds(st, n, loc.crate.root, "", [
          { crate: l.targetName, names: r.names },
        ])
      )
        return false;
    }
  // (b) Path-based scope: explicit `use` items in this block, function and
  // module and each enclosing one, resolved in the macro namespace. Globs
  // are not consulted: a glob that brings in a macro named like a standard
  // prelude macro is an ambiguity error (E0659) wherever it is (crate root,
  // child module, block; workspace, builtin or external target), so in
  // code that compiles a glob never rebinds one (controls4/glob).
  let local = scope;
  for (;;) {
    const uses = st.importsByScope.get(`${file}|${local}`);
    for (const l of uses?.explicit.get(n) ?? [])
      if (!importBindsNoMacro(st, l, n, loc, local)) return false;
    if (!local || local === loc.local) break;
    local = local.includes("::") ? local.slice(0, local.lastIndexOf("::")) : "";
  }
  // Items of the module itself (a crate-root `#[macro_export]` macro, a
  // `pub(crate) use` re-export) found by the ordinary path lookup. The
  // imports themselves were resolved above.
  const found = find(st, n, loc, scope, "macro");
  return !found.symbols.length && !found.failedFiles?.length;
}

/** A path starting at a dependency outside the workspace: its contents are
 * not captured, so "resolves to nothing" proves nothing there. */
export const outsideWorkspace = (
  st: RustResolver,
  path: string,
  loc: Place,
): boolean => {
  const head = path.replace(/^::/, "").split("::")[0]!;
  if (["crate", "self", "super"].includes(head)) return false;
  const manifest = loc.crate.deps.get(head);
  if (manifest)
    return !st.packages.some(
      (c) => c.kind === "lib" && c.manifest === manifest,
    );
  // A registry, git or other dependency with no captured workspace crate.
  return (loc.crate.dependencies ?? []).some((e) => e.name === head);
};

/** `use path as n;` binds no macro: the standard macro's own path, or a
 * workspace path that resolves completely, in the macro namespace, to
 * nothing. A path into a crate outside the workspace fails closed. */
export function importBindsNoMacro(
  st: RustResolver,
  l: GraphLink,
  n: string,
  loc: Place,
  local: string,
): boolean {
  if (
    !possible(st, [
      ...(loc.conditions ?? []),
      ...conditionsFor(st, l, loc.crate.root),
    ])
  )
    return true;
  const target = compact(l.targetName).replace(/^::/, "");
  if (data(l).externCrate) return false;
  // `use std::vec;` names std's own `vec` (module and the same macro).
  if (
    new RegExp(`^(?:std|core|alloc)::${n}$`).test(target) &&
    !st.visiblePrefixes.has(target.split("::")[0]!)
  )
    return true;
  if (outsideWorkspace(st, target, loc)) return false;
  const r = findUsePath(st, target, loc, local, "macro");
  return r.complete && !r.symbols.length && !r.failedFiles?.length;
}

/** Is `name`, written at this point, the standard (or builtin) macro? */
export const standardSafe = (
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
): boolean => {
  const bare = name.replace(/^::/, "");
  if (bare.includes("::")) {
    // `std::name!`: only the path's first segment can be rebound.
    const head = bare.split("::")[0]!,
      last = bare.split("::").at(-1)!;
    return (
      st.sysrootNames.has(head) &&
      !st.visiblePrefixes.has(head) &&
      (!!standardMacroName(st, bare) ||
        consumingBuiltins.has(last) ||
        formatStandardMacros.has(last))
    );
  }
  return (
    (!!standardMacroName(st, bare) ||
      consumingBuiltins.has(bare) ||
      formatStandardMacros.has(bare)) &&
    standardAt(st, bare, site, loc, scope)
  );
};

/** A macro name whose head an enclosing expansion's `use` may rebind. */
export const rebound = (
  st: RustResolver,
  name: string,
  uses: ReadonlySet<string>,
): boolean =>
  uses.has("*") || uses.has(name.replace(/^::/, "").split("::")[0]!);

/**
 * Invoked inside another macro's expansion, `name` can neither define an
 * item, rebind a name in the group it lands in, nor remove code: a safe
 * standard or builtin macro, or a readable workspace macro that is neutral
 * and clean and invokes only harmless macros. Unreadable: not harmless.
 */
export function harmless(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
  from: GraphSymbol | undefined,
  seen: Set<string>,
  uses: ReadonlySet<string>,
): boolean {
  if (rebound(st, name, uses)) return false;
  if (standardSafe(st, name, site, loc, scope)) return true;
  const s = definiteMacro(st, name, site, loc, scope, from);
  if (!s || seen.has(s.id) || seen.size > 16) return false;
  const profile = profileOf(st, s)!;
  return (
    profile.neutral && expansionProved(st, s, site, loc, scope, seen, uses)
  );
}

/** The expansion of `s` itself is clean and every macro it invokes is harmless. */
export function expansionProved(
  st: RustResolver,
  s: GraphSymbol,
  site: GraphLink,
  loc: Place,
  scope: string,
  seen: Set<string>,
  uses: ReadonlySet<string>,
): boolean {
  const profile = profileOf(st, s)!;
  const next = new Set([...seen, s.id]);
  const inner = new Set([...uses, ...profile.useNames]);
  return (
    profile.clean &&
    profile.bodyMacros.every((m) =>
      harmless(st, m.name, site, loc, scope, s, next, inner),
    )
  );
}

/**
 * Names that may shadow call-site names in tokens forwarded through `name`
 * into a standard format macro; null when the forwarding is unproved.
 */
export function forwardShadow(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
  from?: GraphSymbol,
  seen = new Set<string>(),
  uses: ReadonlySet<string> = new Set(),
): Set<string> | null {
  if (rebound(st, name, uses)) return null;
  const std = standardFormatName(name);
  if (
    std &&
    formatStandardMacros.has(std) &&
    standardSafe(st, name, site, loc, scope)
  )
    return new Set();
  const s = definiteMacro(st, name, site, loc, scope, from);
  if (!s || seen.has(s.id) || seen.size > 16) return null;
  const profile = profileOf(st, s)!;
  if (
    !profile.forwards ||
    !expansionProved(st, s, site, loc, scope, seen, uses)
  )
    return null;
  const shadow = new Set(profile.forwardShadow);
  const inner = new Set([...uses, ...profile.useNames]);
  for (const target of profile.forwards) {
    const found = forwardShadow(
      st,
      target,
      site,
      loc,
      scope,
      s,
      new Set([...seen, s.id]),
      inner,
    );
    if (!found) return null;
    for (const x of found) shadow.add(x);
  }
  return shadow;
}

export function collectStandardImportProviders(st: RustResolver) {
  // Compute provenance before adding prospective macro-opacity scopes. An
  // exemption cannot use the opacity it is deciding as its own premise.
  // A captured macro-capable crate unit could be returned under its
  // dependency edge name. Keep the ordinary lookup in that case.
  if (
    !st.scopeAudit &&
    !st.libraryAudit &&
    ![...st.units.values()].some((symbol) => accepts(symbol, "macro"))
  ) {
    const providers = new Set<string>();
    // Use terminal lookup keys, including conditional and semantic export
    // spellings. Keep names from every crate, placement and configuration.
    for (const [path, entries] of st.table) {
      const name = /(?:\||::)([a-zA-Z_][a-zA-Z_0-9]*)$/.exec(path)?.[1];
      if (name && entries.some((symbol) => accepts(symbol, "macro")))
        providers.add(name);
    }
    for (const [name, entries] of st.associatedNames)
      if (entries.some((symbol) => accepts(symbol, "macro")))
        providers.add(name);
    for (const { named } of st.textMacrosByFile.values())
      for (const name of named.keys()) providers.add(name);
    // Named imports can introduce an alias or a possibleImportNames marker
    // even when the target is unknown. Globs only forward captured names.
    for (const { explicit } of st.importsByScope.values())
      for (const name of explicit.keys()) providers.add(name);
    st.standardImportProviders = providers;
  }
}
