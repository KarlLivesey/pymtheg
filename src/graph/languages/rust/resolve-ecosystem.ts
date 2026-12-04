// SPDX-License-Identifier: MIT
/** Proving that a dependency's macro is the one a name means. */
import type { GraphLink } from "../../types.js";
import {
  compatibleRelease,
  compatibleRequirement,
  ecosystemMacros,
} from "./macro-catalog.js";
import { standardMacroName } from "./parse.js";
import { implies } from "./resolve-attributes.js";
import { present } from "./resolve-children.js";
import { data } from "./resolve-common.js";
import { find } from "./resolve-find.js";
import { ownerPlace } from "./resolve-layout.js";
import { itemPresence, possible } from "./resolve-lazy.js";
import { conditionsFor } from "./resolve-places.js";
import {
  canonicalSysrootImport,
  dependencyMacro,
  importedStandardName,
  standardAvailable,
  textualStandardBinding,
} from "./resolve-standard-macros.js";
import type { RustResolver } from "./resolve-state.js";
import { textualMacro } from "./resolve-text-macros.js";
import type { Place } from "./resolve-types.js";

export function ecosystemPath(
  st: RustResolver,
  path: string,
  loc: Place,
  scope: string,
): boolean {
  const parts = path.replace(/^::/, "").split("::");
  if (parts.length !== 2 || !loc.crate.edition) return false;
  const [alias, name] = parts as [string, string];
  if (!dependencyMacro(st, alias, name, loc)) return false;
  // A captured module/import or an unknown glob can override an extern-
  // prelude name. Query the ordinary type namespace, not macro spelling.
  const prefix = find(st, alias, loc, scope, "type");
  if (
    prefix.symbols.length ||
    !prefix.complete ||
    prefix.possibleImportNames?.length
  ) {
    // `extern crate tracing;` is the same dependency, not a local module.
    let local = scope;
    let direct: GraphLink[];
    let globs = false;
    while (true) {
      const uses = st.importsByScope.get(`${loc.file}|${local}`);
      globs ||= !!uses?.globs.length;
      direct = uses?.explicit.get(alias) ?? [];
      if (direct.length || !local || local === loc.local) break;
      local = local.includes("::")
        ? local.slice(0, local.lastIndexOf("::"))
        : "";
    }
    if (
      prefix.symbols.length ||
      !direct.length ||
      !present(st, direct, loc) ||
      direct.some(
        (l) =>
          (!(data(l).externCrate && l.targetName === alias) &&
            // Audited `anyhow::anyhow` is macro-only: importing it does not
            // shadow the crate's type-namespace name with its own macro alias.
            !(
              alias === "anyhow" &&
              name === "anyhow" &&
              !globs &&
              l.targetName === "anyhow::anyhow" &&
              data(l).alias === alias
            )) ||
          itemPresence(st, l).length,
      )
    )
      return false;
  }
  if (loc.crate.edition === "2015")
    return st.ctx.links.some(
      (l) =>
        l.file === loc.crate.root &&
        data(l).externCrate &&
        l.targetName === alias &&
        data(l).alias === alias &&
        conditionsFor(st, l, loc.crate.root).every((c) =>
          implies(st, loc.conditions ?? [], c),
        ),
    );
  return true;
}

export function ecosystemProven(
  st: RustResolver,
  entry: { name: string; scope: string; start?: number },
  loc: Place,
): boolean {
  const site = st.macroSites.get(`${loc.file}|${entry.start}`);
  if (!site) return false;
  loc = {
    ...loc,
    conditions: [
      ...(loc.conditions ?? []),
      ...conditionsFor(st, site, loc.crate.root),
    ],
  };
  if (entry.name.includes("::"))
    return ecosystemPath(st, entry.name, loc, entry.scope);
  const textual = textualMacro(st, entry.name, site, loc, entry.scope);
  if (textual && (textual.symbols.length || !textual.complete)) return false;
  let scope = entry.scope;
  while (true) {
    const uses = st.importsByScope.get(`${loc.file}|${scope}`);
    const direct = (uses?.explicit.get(entry.name) ?? []).filter(
      (l) =>
        !data(l).externCrate &&
        possible(st, [
          ...(loc.conditions ?? []),
          ...conditionsFor(st, l, loc.crate.root),
        ]),
    );
    if (direct.length)
      return (
        present(st, direct, loc) &&
        direct.every(
          (l) =>
            !data(l).glob &&
            ecosystemPath(
              st,
              l.targetName,
              {
                ...loc,
                conditions: [
                  ...(loc.conditions ?? []),
                  ...conditionsFor(st, l, loc.crate.root),
                ],
              },
              scope,
            ),
        )
      );
    if (uses?.globs.length) {
      const supplied = find(st, entry.name, loc, scope, "macro");
      if (
        supplied.symbols.length ||
        !supplied.complete ||
        supplied.possibleImportNames?.includes(entry.name)
      )
        return false;
    }
    if (!scope || scope === loc.local) break;
    scope = scope.includes("::") ? scope.slice(0, scope.lastIndexOf("::")) : "";
  }
  if (loc.noImplicitPrelude) return false;
  let guaranteed = false;
  for (const l of st.externCratesByFile.get(loc.crate.root) ?? []) {
    for (const request of (data(l).macroUseRequests ?? []) as {
      names: string[] | null;
      conditions: string[];
    }[]) {
      if (request.names && !request.names.includes(entry.name)) continue;
      const cs = [...conditionsFor(st, l), ...request.conditions];
      if (!possible(st, [...(loc.conditions ?? []), ...cs])) continue;
      if (canonicalSysrootImport(st, l, loc.crate)) continue;
      const edges = (loc.crate.dependencies ?? []).filter(
        (e) => e.name === l.targetName,
      );
      if (
        edges.length &&
        edges.every((e) => {
          const contract = ecosystemMacros.get(e.packageName ?? "");
          return (
            !!contract &&
            (e.registryVersion === undefined
              ? compatibleRequirement(
                  contract.version,
                  e.registryRequirement,
                  contract.minimum,
                )
              : compatibleRelease(
                  contract.version,
                  e.registryVersion,
                  contract.minimum,
                )) &&
            !contract.names.has(entry.name)
          );
        })
      )
        continue;
      if (
        !dependencyMacro(st, l.targetName, entry.name, {
          ...loc,
          conditions: [...(loc.conditions ?? []), ...cs],
        })
      )
        return false;
      guaranteed ||= cs.every((c) => implies(st, loc.conditions ?? [], c));
    }
  }
  return guaranteed;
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
      : st.visibleMacroNames.has(standardMacroName(entry.name)!) ||
        textualStandardBinding(
          st,
          standardMacroName(entry.name)!,
          entry,
          file,
          loc,
        ) ||
        importedStandardName(st, file, entry.scope, entry.name)) ||
    ownerPlace(st, file, entry.scope).some((p) => p.noImplicitPrelude)
  );
}
