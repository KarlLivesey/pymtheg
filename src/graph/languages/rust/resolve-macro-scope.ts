// SPDX-License-Identifier: MIT
/** The scope effects of macro invocations. */
import type { GraphLink, GraphSymbol, LibraryTarget } from "../../types.js";
import {
  cargoMacroSourceKnown,
  librarySymbol,
  scopeMacroExport,
  type LibraryPath,
} from "./library.js";
import { createLookupMemo } from "./lookup-memo.js";
import {
  dependencyMacroScope,
  isScopeNeutralMacro,
  type MacroScopeEffect,
} from "./macro-scope.js";
import { attributeRules, knownAttributeName } from "./parse.js";
import { data, str } from "./resolve-common.js";
import { possible } from "./resolve-lazy.js";
import {
  hasNoMacroBinding,
  probeMacroBinding,
  standardDerivePath,
} from "./resolve-macro-identity.js";
import {
  definiteMacro,
  profileOf,
  siteLoc,
  standardSafe,
} from "./resolve-macro-safety.js";
import { derivesMacroName } from "./resolve-scope-effects.js";
import {
  canonicalSysrootImport,
  macroUseDerive,
  macroUseProcMacro,
} from "./resolve-standard-macros.js";
import type { RustResolver } from "./resolve-state.js";
import { textualMacro } from "./resolve-text-macros.js";
import type { OpaqueOrigin, Place } from "./resolve-types.js";

export function scopeMacroUseCompetes(
  st: RustResolver,
  name: string,
  loc: Place,
  scope: string,
): boolean {
  if (!macroUseProcMacro(st, loc.crate.root, name)) return false;
  const imports = (st.externCratesByFile.get(loc.crate.root) ?? []).filter(
    (link) =>
      !str(data(link).scope) &&
      (
        (data(link).macroUseRequests ?? []) as {
          names: string[] | null;
          conditions: string[];
        }[]
      ).some((request) => !request.names || request.names.includes(name)),
  );
  if (!imports.length) return true;
  return imports.some((link) => {
    if (canonicalSysrootImport(st, link, loc.crate)) return false;
    const path = `$extern::${link.targetName}`;
    // A missing or uncaptured crate can export this name. A captured facade
    // must also have a complete export lookup, including any expansion in
    // its module that could insert a reexport.
    const root = probeMacroBinding(
      st,
      path,
      loc,
      scope,
      "attribute",
      "type",
      undefined,
      true,
    );
    if (!root.complete || root.failedFiles?.length || root.symbols.length !== 1)
      return true;
    return !hasNoMacroBinding(
      st,
      probeMacroBinding(
        st,
        `${path}::${name}`,
        loc,
        scope,
        "attribute",
        "macro",
        undefined,
        true,
      ),
    );
  });
}

export function standardScopeAttribute(
  st: RustResolver,
  name: string,
  loc: Place,
  scope: string,
): boolean {
  const head = name.split("::")[0]!;
  const rule = attributeRules.get(head);
  if (!rule || !knownAttributeName(name)) return false;
  if (rule.category === "builtin") return true;
  if (!loc.crate.edition || loc.noImplicitPrelude) return false;
  const tool = rule.category === "tool";
  if (!tool && scopeMacroUseCompetes(st, head, loc, scope)) return false;
  return hasNoMacroBinding(
    st,
    probeMacroBinding(
      st,
      head,
      loc,
      scope,
      "attribute",
      tool ? "type" : "macro",
      head,
    ),
  );
}

export function scopeMacroTarget(
  st: RustResolver,
  path: string,
  flavor: "derive" | "attribute" | "bang",
  loc: Place,
  scope: string,
  site: GraphLink | undefined,
  found?: { binding?: LibraryPath },
): LibraryTarget | "standard derive" | undefined {
  const parts = path.replace(/^::/, "").split("::");
  if (
    !loc.crate.edition ||
    !parts.every((part) => /^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(part))
  )
    return undefined;
  const bare = parts.length === 1 && !path.startsWith("::");
  const head = parts[0]!;
  if (
    bare &&
    ((flavor === "bang"
      ? macroUseDerive(st, loc.crate.root, head)
      : scopeMacroUseCompetes(st, head, loc, scope)) ||
      (flavor === "bang" &&
        (!site || textualMacro(st, head, site, loc, scope))))
  )
    return undefined;
  const prelude =
    bare &&
    flavor === "derive" &&
    !loc.noImplicitPrelude &&
    st.standardDerives.has(head)
      ? head
      : undefined;
  const result = probeMacroBinding(
    st,
    path,
    loc,
    scope,
    flavor === "bang" ? "bang" : "attribute",
    "macro",
    prelude,
  );
  if (prelude && hasNoMacroBinding(st, result)) return "standard derive";
  const binding = result.library;
  if (
    !result.complete ||
    result.symbols.length ||
    result.failedFiles?.length ||
    !binding?.parts.length
  )
    return undefined;
  if (flavor === "derive" && standardDerivePath(st, binding))
    return "standard derive";
  if (
    binding.unit.ecosystem === "cargo" &&
    ((bare && !binding.namedImport) || !cargoMacroSourceKnown(binding))
  )
    return undefined;
  const facet = scopeMacroExport(binding);
  const exported = facet === "type-derive" ? "derive" : facet;
  const competingPrelude =
    prelude || (bare && flavor === "attribute" && knownAttributeName(head));
  if (
    (exported && exported !== "multiple" && exported !== flavor) ||
    (competingPrelude && exported !== flavor)
  )
    return undefined;
  if (found) found.binding = binding;
  return {
    ...binding.unit,
    symbol: librarySymbol(binding, flavor),
    evidence: binding.imported ? "import-binding" : "qualified-path",
  };
}

export function standardScopeMacro(
  st: RustResolver,
  name: string,
  site: GraphLink,
  loc: Place,
  scope: string,
): boolean {
  const parts = name.replace(/^::/, "").split("::");
  const head = parts[0]!;
  return (
    (parts.length === 1 ||
      (!loc.crate.deps.has(head) &&
        !st.opaqueStandardRoots.get(loc.crate.root)?.has(head))) &&
    standardSafe(st, name, site, loc, scope)
  );
}

export function standardThreadLocal(
  st: RustResolver,
  path: string,
  loc: Place,
): boolean {
  return (
    /^(?:::)?std::thread_local$/.test(path) &&
    !(path.startsWith("::") && loc.crate.edition === "2015") &&
    !loc.crate.deps.has("std") &&
    !st.visiblePrefixes.has("std") &&
    !st.opaqueStandardRoots.get(loc.crate.root)?.has("std")
  );
}

export function localMacroScope(
  st: RustResolver,
  symbol: GraphSymbol,
  site: GraphLink,
  loc: Place,
  scope: string,
  lookups: Set<string>,
): { names: ReadonlySet<string>; takesName: boolean } | undefined {
  type Summary = { names: ReadonlySet<string>; takesName: boolean };
  const summaries = new Map<string, Summary | undefined>();
  function summarize(s: GraphSymbol, depth: number): Summary | undefined {
    if (summaries.has(s.id)) return summaries.get(s.id);
    const profile = profileOf(st, s);
    if (!profile?.scope || profile.scope.opaque || depth > 16) return undefined;
    if (data(s).localInnerMacros && profile.nested.length) return undefined;
    summaries.set(s.id, undefined);
    const names = new Set(profile.scope.names);
    let takesName = profile.scope.inputCanBind;
    for (const path of profile.nested) {
      recordMacroHead(st, lookups, path);
      if (
        standardScopeMacro(st, path, site, loc, scope) ||
        standardThreadLocal(st, path, loc)
      )
        continue;
      const nested = definiteMacro(st, path, site, loc, scope, s);
      const child = nested && summarize(nested, depth + 1);
      if (!child) return undefined;
      for (const name of child.names) names.add(name);
      takesName ||= child.takesName;
    }
    const summary = { names, takesName };
    summaries.set(s.id, summary);
    return summary;
  }
  return summarize(symbol, 0);
}

export function recordMacroHead(
  st: RustResolver,
  lookups: Set<string>,
  path: string,
): void {
  const head = path.replace(/^::/, "").split("::", 1)[0]!;
  if (head && !["$crate", "crate", "self", "super"].includes(head))
    lookups.add(head.normalize());
}

export function macroScopeEffect(
  st: RustResolver,
  origin: OpaqueOrigin,
): MacroScopeEffect | undefined {
  const { loc, name, scope, start, input } = origin;
  if (loc.uncertain || loc.directoryUnverified) return;
  const attributeAt = origin.conditions
    ? {
        ...loc,
        conditions: [...(loc.conditions ?? []), ...origin.conditions],
      }
    : loc;
  if (
    origin.attribute &&
    name !== "derive" &&
    standardScopeAttribute(st, name, attributeAt, scope)
  ) {
    return { names: st.noMacroNames };
  }
  if (!input) return;
  const sites = origin.attribute
    ? (st.attributesByStart.get(`${loc.file}|${start}`) ?? [])
    : [st.macroSites.get(`${loc.file}|${start}`)].filter(
        (site): site is GraphLink => !!site,
      );
  if (!sites.length && (!origin.attribute || name === "derive")) return;
  const names = new Set<string>();
  const lookups = new Set<string>();
  for (const site of sites.length ? sites : [undefined]) {
    const at = site ? siteLoc(st, site, loc) : attributeAt;
    if (!possible(st, at.conditions ?? [])) continue;
    const path = site?.targetName ?? name;
    const flavor = !origin.attribute
      ? "bang"
      : name === "derive"
        ? "derive"
        : "attribute";
    if (flavor === "derive" && !standardScopeAttribute(st, "derive", at, scope))
      return;
    if (!origin.attribute && site) {
      // Preserve the C-12 check for names used by the invocation and any
      // transcriber calls. An expansion competing with an established
      // written attribute binding is an expansion-time ambiguity in rustc.
      recordMacroHead(st, lookups, path);
      if (standardScopeMacro(st, name, site, at, scope)) continue;
      const local = definiteMacro(st, name, site, at, scope);
      if (local) {
        if (input.identifierList && profileOf(st, local)?.scope.implOnly)
          continue;
        const introduced = localMacroScope(st, local, site, at, scope, lookups);
        if (!introduced) return;
        for (const binding of introduced.names) names.add(binding);
        // An input identifier may become an item name deep in a nested
        // expansion, or a block binding passed through a metavariable.
        if (introduced.takesName)
          for (const binding of input.names) names.add(binding);
        continue;
      }
    }
    const found: { binding?: LibraryPath } = {};
    const macro = scopeMacroTarget(st, path, flavor, at, scope, site, found);
    if (macro === "standard derive") continue;
    if (!macro?.symbol) return;
    if (
      !origin.attribute &&
      macro.ecosystem === "rust-std" &&
      macro.unit === "std" &&
      macro.symbol === "thread_local!"
    ) {
      if (input.hasAttributes) return;
      for (const binding of input.names) names.add(binding);
      continue;
    }
    if (
      macro.ecosystem === "rust-std" &&
      macro.evidence !== "declared-builtin" &&
      /!$/.test(macro.symbol) &&
      isScopeNeutralMacro(macro.symbol.slice(0, -1))
    )
      continue;
    // A dependency's macro_rules! is read from its locked source.
    const source = found.binding?.source;
    const introduced =
      !origin.attribute && site && source
        ? dependencyMacroScope(source, found.binding!.parts, (nested) => {
            recordMacroHead(st, lookups, nested);
            return (
              standardScopeMacro(st, nested, site, at, scope) ||
              standardThreadLocal(st, nested, at)
            );
          })
        : undefined;
    if (introduced) {
      if (input.identifierList && introduced.implOnly) continue;
      for (const binding of introduced.names) names.add(binding);
      if (introduced.takesName)
        for (const binding of input.names) names.add(binding);
      continue;
    }
    // Without the macro's source its expansion is not known.
    return;
  }
  return {
    names: names.size ? names : st.noMacroNames,
    ...(lookups.size ? { lookups } : {}),
  };
}

/** One opaque scope's macro effects and their bound. */
function prepareScopeBound(
  st: RustResolver,
  scope: string,
  origins: readonly OpaqueOrigin[],
) {
  const producers = new Map<string, number>();
  const derivedProducers: MacroScopeEffect[] = [];
  for (const origin of origins) {
    const effect = macroScopeEffect(st, origin);
    if (!effect) continue;
    st.scopeEffects.set(origin, effect);
    if (effect.derivedNames?.size) derivedProducers.push(effect);
    for (const name of effect.names)
      producers.set(name, (producers.get(name) ?? 0) + 1);
  }
  // A sibling expansion can change which macro another expansion calls.
  // The token bound only applies as long as those macro paths stay stable.
  for (const origin of origins) {
    const effect = st.scopeEffects.get(origin);
    if (
      effect &&
      [...(effect.lookups ?? [])].some(
        (name) =>
          (producers.get(name) ?? 0) > Number(effect.names.has(name)) ||
          derivedProducers.some(
            (other) => other !== effect && derivesMacroName(st, other, name),
          ),
      )
    )
      st.scopeEffects.delete(origin);
  }
  if (origins.every((origin) => st.scopeEffects.has(origin))) {
    const effects = origins.map((origin) => st.scopeEffects.get(origin)!);
    st.scopeBounds.set(
      scope,
      effects.length === 1
        ? effects[0]!
        : {
            names: new Set(effects.flatMap((effect) => [...effect.names])),
            ...(derivedProducers.length
              ? {
                  derivedNames: new Set(
                    effects.flatMap((effect) => [
                      ...(effect.derivedNames ?? []),
                    ]),
                  ),
                }
              : {}),
            ...(effects.some((effect) => effect.assumed)
              ? { assumed: true }
              : {}),
          },
    );
  }
}

/** Every opaque scope's bound at once, as the scope audit reads them. */
export function prepareMacroScopeEffects(st: RustResolver) {
  for (const [scope, origins] of st.opaqueOrigins)
    if (!st.hardOpaqueScopes.has(scope)) prepareScopeBound(st, scope, origins);
}

/** The modes every lookup reads, as they stand when decisions begin. */
const MODES = [
  "libraryLookup",
  "libraryAttributeStart",
  "libraryImportScope",
  "libraryProbe",
  "protectModuleImports",
  "scopeMode",
  "macroIdentityProbe",
  "macroIdentityFlavor",
  "macroIdentityPrelude",
  "expansionLookup",
  "expansionPrelude",
  "auditingMacroIdentity",
  "auditedMacroRefusal",
  "buildingHelperExports",
  "diagnosingLibrary",
  "libraryDiagnostic",
  "lookupFactsFinal",
  "earlyLookupEpoch",
  "scopeChanges",
  "scopeReads",
  "deepestLookup",
  "activeLookup",
] as const;
type Modes = Partial<Record<(typeof MODES)[number], unknown>>;
const modesOf = (st: RustResolver): Modes =>
  Object.fromEntries(MODES.map((field) => [field, st[field]]));

/**
 * Decisions read each opaque scope's bound when they first need it
 * (`ensureScopeBound`), instead of every scope's being computed up front.
 */
export function startScopeEffects(st: RustResolver) {
  st.decisionModes = modesOf(st);
  st.scopeEffectsReady = true;
}

/**
 * Computes one opaque scope's bound the first time it is read: alone, from
 * fresh lookup caches, with the modes decisions began with and none of the
 * caller's lookup state, so the bound is the same whichever lookups ran
 * before it (C-36). An identity probe must not populate ordinary lookup
 * caches: it can traverse a cfg-dependent import cycle in a different
 * order. Its cuts are isolated cuts, never decision cuts.
 */
export function ensureScopeBound(st: RustResolver, scope: string) {
  const start = st.decisionModes;
  if (!start || st.boundScopes.has(scope)) return;
  st.boundScopes.add(scope);
  const origins = st.opaqueOrigins.get(scope);
  if (!origins || st.hardOpaqueScopes.has(scope)) return;
  const saved = {
    memo: st.memo,
    unprovedImports: st.unprovedImports,
    incompleteLookups: st.incompleteLookups,
    observedIncompleteGuards: st.observedIncompleteGuards,
    observedImportProofs: st.observedImportProofs,
    lookupRevision: st.lookupRevision,
    cycleCuts: st.cycleCuts,
    modes: modesOf(st),
    activeMacroImports: st.activeMacroImports.splice(0),
    importExpansions: [...st.importExpansions],
    helperBusy: [...st.helperBusy],
    lazyBusy: [...st.lazyBusy],
    rootScopeReads: st.rootScopeReads.splice(0),
  };
  st.memo = new Map();
  st.unprovedImports = new Map();
  st.incompleteLookups = createLookupMemo();
  st.observedIncompleteGuards = new Set();
  st.observedImportProofs = new Set();
  Object.assign(st, start);
  st.importExpansions.clear();
  st.helperBusy.clear();
  st.lazyBusy.clear();
  st.preparingScopes = true;
  try {
    prepareScopeBound(st, scope, origins);
  } finally {
    st.isolatedCuts += st.cycleCuts - saved.cycleCuts;
    st.memo = saved.memo;
    st.unprovedImports = saved.unprovedImports;
    st.incompleteLookups = saved.incompleteLookups;
    st.observedIncompleteGuards = saved.observedIncompleteGuards;
    st.observedImportProofs = saved.observedImportProofs;
    st.lookupRevision = saved.lookupRevision;
    st.cycleCuts = saved.cycleCuts;
    Object.assign(st, saved.modes);
    st.activeMacroImports.splice(0, Infinity, ...saved.activeMacroImports);
    st.importExpansions.clear();
    for (const [key, value] of saved.importExpansions)
      st.importExpansions.set(key, value);
    st.helperBusy.clear();
    for (const key of saved.helperBusy) st.helperBusy.add(key);
    st.lazyBusy.clear();
    for (const key of saved.lazyBusy) st.lazyBusy.add(key);
    st.rootScopeReads.splice(0, Infinity, ...saved.rootScopeReads);
    st.preparingScopes = false;
  }
}
