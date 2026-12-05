// SPDX-License-Identifier: MIT
/** Captured module exports of the library crates. */
import type { Crate } from "./cargo.js";
import { attributeRules, type MacroUseImport } from "./parse.js";
import { neutralStandardMacros } from "./resolve-standard-names.js";
import { compact, data, str } from "./resolve-common.js";
import { ownerPlace } from "./resolve-layout.js";
import { possible } from "./resolve-lazy.js";
import { findUsePath } from "./resolve-lookup-path.js";
import type { RustResolver } from "./resolve-state.js";
import type { Place } from "./resolve-types.js";

/**
 * The captured exports of every library crate: with `helpersOnly`, the
 * names that can bind an inferred derive helper. A pure function of the
 * snapshot's symbols, places, imports and attribute rules, all fixed
 * before setup's first lookup. While the helper map is being built,
 * `readableMacroUseBinds` answers helper questions with `true` and no
 * lazy answer is stored (`lazyCompute`). C-36: setup ends by building
 * both maps afresh, in both passes, so no decision reads a map built
 * part-way through setup.
 */
export function captureExports(
  st: RustResolver,
  helpersOnly: boolean,
): Map<string, Set<string>> {
  if (helpersOnly) st.buildingHelperExports = true;
  try {
    const libs = new Map(
      st.packages.filter((c) => c.kind === "lib").map((c) => [c.root, c]),
    );
    const exports = new Map<string, Set<string>>();
    const aliases = new Map<
      string,
      { raw: string; scope: string; crate: Crate }[]
    >();
    const globs: { raw: string; scope: string; crate: Crate }[] = [];
    const key = (manifest: string, q: string) => manifest + "|" + q;
    const get = (manifest: string, q: string) => {
      const k = key(manifest, q);
      let names = exports.get(k);
      if (!names) {
        names = new Set();
        exports.set(k, names);
      }
      return names;
    };
    const qualifiedScope = (loc: Place, local: string) =>
      [loc.scope, local.slice(loc.local.length).replace(/^::/, "")]
        .filter(Boolean)
        .join("::");
    for (const loc of st.places)
      if (libs.has(loc.crate.root)) get(loc.crate.manifest, loc.scope);
    const watched = (name: string) => {
      const rule = attributeRules.get(name);
      return (
        (helpersOnly && st.inferredHelperNames.has(name)) ||
        neutralStandardMacros(st).has(name) ||
        (!!rule && rule.category !== "builtin")
      );
    };
    for (const symbol of st.symbols)
      if (data(symbol).visibility === "pub") {
        const d = data(symbol),
          conditionalMacro =
            d.namespaceUnverified === true && Array.isArray(d.procMacroKinds);
        const names = [
          ...(symbol.kind === "macro" || d.semanticKind === "macro"
            ? [str(d.exportedMacroName) || symbol.name]
            : []),
          ...(conditionalMacro
            ? (d.procMacroKinds as string[]).some((k) =>
                ["proc_macro", "proc_macro_attribute"].includes(k),
              )
              ? [symbol.name]
              : []
            : []),
          ...(conditionalMacro
            ? ((d.exportedMacroNames ?? []) as string[])
            : []),
        ]
          .map(compact)
          .filter(watched);
        if (!names.length) continue;
        for (const loc of ownerPlace(st, symbol.file, str(d.scope)))
          if (
            libs.has(loc.crate.root) &&
            possible(st, [
              ...(loc.conditions ?? []),
              ...((d.conditions ?? []) as string[]),
            ])
          )
            for (const name of names)
              get(
                loc.crate.manifest,
                symbol.kind === "macro"
                  ? ""
                  : qualifiedScope(loc, str(d.scope)),
              ).add(name);
      }
    const functionRegions = new Map<string, { start: number; end: number }[]>();
    for (const symbol of st.symbols)
      if (["function", "method"].includes(symbol.kind)) {
        const ranges = functionRegions.get(symbol.file) ?? [];
        ranges.push(symbol.range);
        functionRegions.set(symbol.file, ranges);
      }
    for (const link of st.ctx.links)
      if (
        link.kind === "imports" &&
        !(functionRegions.get(link.file) ?? []).some(
          (r) => r.start <= link.range.start && r.end >= link.range.end,
        )
      )
        for (const loc of ownerPlace(st, link.file, str(data(link).scope)))
          if (
            libs.has(loc.crate.root) &&
            possible(st, [
              ...(loc.conditions ?? []),
              ...((data(link).conditions ?? []) as string[]),
            ])
          ) {
            const q = qualifiedScope(loc, str(data(link).scope)),
              raw = compact(link.targetName),
              alias = compact(str(data(link).alias) || raw.split("::").at(-1)!);
            if (!exports.has(key(loc.crate.manifest, q))) continue;
            if (!data(link).glob) {
              const k = key(
                  loc.crate.manifest,
                  [q, alias].filter(Boolean).join("::"),
                ),
                entries = aliases.get(k) ?? [];
              entries.push({ raw, scope: q, crate: loc.crate });
              aliases.set(k, entries);
              if (data(link).visibility === "pub" && watched(alias)) {
                // macro_use imports only the macro namespace. A captured
                // module/type re-export is not a competing helper attribute.
                const target = helpersOnly
                  ? findUsePath(st, raw, loc, str(data(link).scope), "macro")
                  : null;
                if (!target?.complete || target.symbols.length)
                  get(loc.crate.manifest, q).add(alias);
              }
            } else if (data(link).visibility === "pub")
              globs.push({ raw, scope: q, crate: loc.crate });
          }
    const modules = (
      raw: string,
      c: Crate,
      scope: string,
      seen = new Set<string>(),
    ): string[] => {
      const visit = key(c.manifest, scope) + "|" + raw;
      if (seen.has(visit)) return [];
      const next = new Set([...seen, visit]);
      const absolute = raw.startsWith("::"),
        parts = raw
          .replace(/^::/, "")
          .split("::")
          .filter((x) => x !== "*");
      let current = scope,
        explicit = false;
      if (parts[0] === "crate") {
        parts.shift();
        current = "";
        explicit = true;
      } else if (parts[0] === "self") {
        parts.shift();
        explicit = true;
      }
      while (parts[0] === "super") {
        parts.shift();
        current = current.includes("::")
          ? current.slice(0, current.lastIndexOf("::"))
          : "";
        explicit = true;
      }
      const found: string[] = [];
      if (!explicit && parts.length) {
        const dep = c.deps.get(parts[0]!);
        if (dep) {
          const k = key(dep, parts.slice(1).join("::"));
          if (exports.has(k)) found.push(k);
        }
      }
      for (const q of explicit
        ? [current]
        : absolute || c.edition === "2015"
          ? [""]
          : [...new Set([current, ""])]) {
        const path = [q, ...parts].filter(Boolean).join("::"),
          k = key(c.manifest, path);
        if (exports.has(k)) found.push(k);
        if (parts.length)
          for (const a of aliases.get(
            key(c.manifest, [q, parts[0]].filter(Boolean).join("::")),
          ) ?? []) {
            const edge =
              "alias:" +
              key(c.manifest, [q, parts[0]].filter(Boolean).join("::")) +
              "|" +
              a.raw;
            if (next.has(edge)) continue;
            found.push(
              ...modules(
                [a.raw, ...parts.slice(1)].join("::"),
                a.crate,
                a.scope,
                new Set([...next, edge]),
              ),
            );
          }
      }
      return [...new Set(found)];
    };
    const edges = globs.flatMap((g) =>
      modules(g.raw, g.crate, g.scope).map((source) => ({
        source,
        dest: key(g.crate.manifest, g.scope),
      })),
    );
    // Finite names and module nodes: deterministic fixed point, no time bound.
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of edges)
        for (const name of exports.get(e.source) ?? []) {
          const dest = exports.get(e.dest)!;
          if (!dest.has(name)) {
            dest.add(name);
            changed = true;
          }
        }
    }
    return new Map(
      st.packages
        .filter((c) => c.kind === "lib")
        .map((c) => [
          c.manifest,
          exports.get(key(c.manifest, "")) ?? new Set<string>(),
        ]),
    );
  } finally {
    if (helpersOnly) st.buildingHelperExports = false;
  }
}

export function readableMacroUseBinds(
  st: RustResolver,
  head: string,
  file: string,
  scope: string,
  imports: readonly MacroUseImport[],
  helpersOnly = false,
): boolean {
  if (helpersOnly && st.buildingHelperExports) return true;
  if (!imports.length) return false;
  head = head.split("::")[0]!;
  const manifests = new Set(
    ownerPlace(st, file, scope).flatMap((own) =>
      imports.flatMap((request) => {
        if (request.names && !request.names.includes(head)) return [];
        const manifest = own.crate.deps.get(request.crate);
        return manifest &&
          st.packages.some((c) => c.kind === "lib" && c.manifest === manifest)
          ? [manifest]
          : [];
      }),
    ),
  );
  if (!manifests.size) return false;
  const captured = helpersOnly
    ? (st.capturedHelperExports ??= captureExports(st, true))
    : (st.capturedMacroExports ??= captureExports(st, false));
  for (const manifest of manifests)
    if (captured.get(manifest)?.has(head)) return true;
  return false;
}
