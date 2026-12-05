// SPDX-License-Identifier: MIT
/** Standard and imported macro names in scope. */
import type { GraphLink } from "../../types.js";
import type { Crate } from "./cargo.js";
import {
  attributeBindingShadows,
  attributeRules,
  knownAttributeName,
  type MacroUseImport,
} from "./parse.js";
import {
  neutralStandardMacros,
  standardMacroName,
} from "./resolve-standard-names.js";
import { standardMacroUnits } from "./library-std.js";
import { implies } from "./resolve-attributes.js";
import { data, str } from "./resolve-common.js";
import { readableMacroUseBinds } from "./resolve-exports.js";
import { corePreludeUnavailable, find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence, possible, shadowFromParents } from "./resolve-lazy.js";
import { importBindsNoMacro } from "./resolve-macro-safety.js";
import { conditionsFor } from "./resolve-places.js";
import type { RustResolver } from "./resolve-state.js";
import { textualMacro } from "./resolve-text-macros.js";
import type { Place } from "./resolve-types.js";

export function indexStandardMacroUses(st: RustResolver) {
  for (const f of st.ctx.files)
    for (const b of (data(f.result).attributeBindings ?? []) as {
      macroUseImports?: MacroUseImport[];
    }[])
      for (const request of b.macroUseImports ?? [])
        for (const loc of ownerPlace(st, f.path, "")) {
          const known = st.macroUseCrates.get(loc.crate.root);
          if (known === null) continue;
          st.macroUseCrates.set(
            loc.crate.root,
            request.names
              ? new Set([...(known ?? []), ...request.names])
              : null,
          );
        }
  st.macroSites = new Map(
    st.ctx.links
      .filter((l) => l.kind === "macros" && !data(l).libraryMacroFlavor)
      .map((l) => [`${l.file}|${l.range.start}`, l]),
  );
  st.textualMacroNames = new Set(
    st.symbols
      .filter((s) => s.kind === "macro" && data(s).macroRules)
      .map((s) => s.name),
  );
  st.visibleMacroNames = new Set(
    st.symbols
      .filter(
        (s) =>
          (s.kind === "macro" && !data(s).macroRules) ||
          data(s).semanticKind === "macro",
      )
      .map((s) => s.name),
  );

  for (const f of st.ctx.files)
    for (const b of (data(f.result).attributeBindings ?? []) as {
      macroUseImports?: MacroUseImport[];
    }[])
      for (const request of b.macroUseImports ?? []) {
        if (
          st.sysrootNames.has(request.crate) &&
          ownerPlace(st, f.path, "").every(
            (loc) => !loc.crate.deps.has(request.crate),
          )
        )
          continue;
        for (const name of request.names ?? []) st.visibleMacroNames.add(name);
        if (!request.names)
          for (const name of neutralStandardMacros(st))
            if (readableMacroUseBinds(st, name, f.path, "", [request]))
              st.visibleMacroNames.add(name);
      }
  st.visiblePrefixes = new Set(
    st.symbols
      .filter((s) => ["module", "type", "struct", "enum"].includes(s.kind))
      .map((s) => s.name),
  );

  for (const l of st.ctx.links)
    if (l.kind === "imports" && !data(l).glob)
      if (
        !ownerPlace(st, l.file, str(data(l).scope)).every((loc) =>
          canonicalSysrootImport(st, l, loc.crate),
        )
      )
        st.visiblePrefixes.add(str(data(l).alias));

  for (const c of st.packages)
    for (const name of c.deps.keys()) st.visiblePrefixes.add(name);
}

export const macroUseDerive = (
  st: RustResolver,
  root: string,
  name: string,
): boolean => {
  if (!st.macroUseCrates.has(root)) return false;
  const names = st.macroUseCrates.get(root);
  return names === null || !!names?.has(name);
};

export function opaqueAttribute(
  st: RustResolver,
  raw: string,
  loc: Place,
  scope: string,
  conditions: string[] = [],
): boolean {
  if (!possible(st, conditions)) return false;
  const a = raw.replace(/^#!?\[|\]$/g, "").trim(),
    name = a.match(/^[\w:]+/)?.[0] ?? "";
  let shadow = false;
  const rule = attributeRules.get(name.split("::")[0]!);
  if (rule && rule.category !== "builtin") {
    let local = scope;
    while (true) {
      const b = st.attributeBindings.get(loc.file + "|" + local);
      if (
        b &&
        attributeBindingShadows(
          name,
          b.names.includes(name.split("::")[0]!) ||
            readableMacroUseBinds(
              st,
              name,
              loc.file,
              local,
              b.macroUseImports ?? [],
            ),
          !!b.macroUse,
        )
      )
        shadow = true;
      if (!local || local === loc.local) break;
      local = local.includes("::")
        ? local.slice(0, local.lastIndexOf("::"))
        : "";
    }
    shadow ||= shadowFromParents(st, { file: loc.file, scope, name });
  }
  if (!knownAttributeName(name, shadow)) return true;
  if (name !== "derive") return false;
  const names = a
    .slice(a.indexOf("(") + 1, a.lastIndexOf(")"))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (
    names.some(
      (n) =>
        !st.standardDerives.has(n) || macroUseDerive(st, loc.crate.root, n),
    )
  )
    return true;
  // A glob cannot supply a standard derive name while the prelude does:
  // rustc rejects a glob-imported macro competing with an outer binding
  // (E0659). Without the prelude the glob may be the only binding.
  const globsCompete = loc.noImplicitPrelude || corePreludeUnavailable(st, loc);
  let local = scope;
  while (true) {
    const uses = st.importsByScope.get(`${loc.file}|${local}`);
    if (
      (globsCompete && uses?.globs.length) ||
      names.some((n) => uses?.explicit.has(n))
    )
      return true;
    if (local === loc.local || !local) break;
    local = local.includes("::") ? local.slice(0, local.lastIndexOf("::")) : "";
  }
  return false;
}

export const canonicalSysrootImport = (
  st: RustResolver,
  l: GraphLink,
  crate: Crate,
): boolean =>
  !!data(l).externCrate &&
  st.sysrootNames.has(l.targetName) &&
  data(l).alias === l.targetName &&
  !crate.deps.has(l.targetName) &&
  !itemPresence(st, l).length;

export function standardAvailable(
  st: RustResolver,
  entry: { name: string; scope: string; start?: number },
  loc: Place,
): boolean {
  const site = st.macroSites.get(`${loc.file}|${entry.start}`);
  const conditions = [
    ...(loc.conditions ?? []),
    ...(site ? conditionsFor(st, site) : []),
  ];
  const noStd = (
    (data(st.units.get(loc.crate.root) ?? {}).noStdConditions ??
      []) as string[][]
  ).some((cs) => possible(st, [...conditions, ...cs]));
  const parts = entry.name.replace(/^::/, "").split("::");
  const name = parts.at(-1)!;
  const imported = (crate: string, macros: boolean) =>
    (st.externCratesByFile.get(loc.crate.root) ?? []).some(
      (l) =>
        l.file === loc.crate.root &&
        str(data(l).scope) === "" &&
        l.targetName === crate &&
        canonicalSysrootImport(st, l, loc.crate) &&
        conditionsFor(st, l).every((c) => implies(st, conditions, c)) &&
        (!macros ||
          (
            (data(l).macroUseRequests ?? []) as {
              conditions: string[];
              names: string[] | null;
            }[]
          ).some(
            (r) =>
              (!r.names || r.names.includes(name)) &&
              r.conditions.every((c) => implies(st, conditions, c)),
          )),
    );
  if (parts.length > 1) {
    if (parts[0] === "alloc") return imported("alloc", false);
    if (parts[0] === "std" && noStd) return imported("std", false);
    return true;
  }
  // Where the macro is defined: core's are always there, alloc's and std's
  // only through their crate.
  const units = standardMacroUnits(name);
  if (!noStd || units.has("core")) return true;
  return (
    imported("std", true) || (units.has("alloc") && imported("alloc", true))
  );
}

export function textualStandardBinding(
  st: RustResolver,
  name: string,
  entry: { scope: string; start?: number },
  file: string,
  loc: Place,
): boolean {
  if (!st.textualMacroNames.has(name)) return false;
  const site = st.macroSites.get(`${file}|${entry.start}`);
  if (!site) return true;
  const textual = textualMacro(st, name, site, { ...loc, file }, entry.scope);
  return !!textual?.symbols.length;
}

export function importedStandardName(
  st: RustResolver,
  file: string,
  scope: string,
  name: string,
): boolean {
  if (
    st.standardImportProviders &&
    !st.libraryLookup &&
    !st.macroIdentityProbe &&
    !st.macroIdentityFlavor &&
    !st.activeLookup &&
    !st.activeMacroImports.length &&
    /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(name) &&
    !["_", "crate", "self", "super"].includes(name) &&
    !st.standardImportProviders.has(name)
  )
    return false;
  return ownerPlace(st, file, scope).some((loc) => {
    let local = scope,
      resolved = false;
    while (true) {
      // R1-K: an explicit import binds the macro name unless it resolves
      // to std's own macro path or, completely, to no macro (a function,
      // a module). The nearest explicit import decides.
      const explicit = st.importsByScope
        .get(`${file}|${local}`)
        ?.explicit.get(name);
      if (explicit?.length) {
        if (!explicit.every((l) => importBindsNoMacro(st, l, name, loc, local)))
          return true;
        resolved = true;
        break;
      }
      if (!local || local === loc.local) break;
      local = local.includes("::")
        ? local.slice(0, local.lastIndexOf("::"))
        : "";
    }
    const found = find(st, name, loc, scope, "macro");
    return (
      !!found.symbols.length ||
      (!resolved && !!found.possibleImportNames?.includes(name))
    );
  });
}

/** The standard-macro exemption's checks, for one name at one site. */
export function standardUnsafe(
  st: RustResolver,
  entry: { name: string; scope: string; start?: number },
  file: string,
  loc: Place,
): boolean {
  return (
    !standardAvailable(st, entry, { ...loc, file }) ||
    (entry.name.includes("::")
      ? st.visiblePrefixes.has(entry.name.replace(/^::/, "").split("::")[0]!)
      : st.visibleMacroNames.has(standardMacroName(st, entry.name)!) ||
        textualStandardBinding(
          st,
          standardMacroName(st, entry.name)!,
          entry,
          file,
          loc,
        ) ||
        importedStandardName(st, file, entry.scope, entry.name)) ||
    ownerPlace(st, file, entry.scope).some((p) => p.noImplicitPrelude)
  );
}
