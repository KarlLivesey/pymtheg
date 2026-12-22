// SPDX-License-Identifier: MIT
/** The run's symbols, module conditions and module directories. */
import type { GraphLink, GraphSymbol } from "../../types.js";
import { crates } from "./cargo.js";
import { contextOf } from "./resolve-attributes.js";
import { data, str } from "./resolve-common.js";
import { layoutPlaces, ownerPlace } from "./resolve-layout.js";
import { shadowFromParents } from "./resolve-lazy.js";
import type { RustResolver } from "./resolve-state.js";
import type { Data } from "./resolve-types.js";
import { macroCallOf } from "./toolchain-macro-items.js";
import { posix as p } from "node:path";

export function indexSymbols(st: RustResolver) {
  st.failedFiles = new Set(
    st.ctx.files
      .filter((f) => f.module === "rust" && f.result.status === "failed")
      .map((f) => f.path),
  );
  const symbols = st.ctx.symbols.filter(
    (s) => s.module === "rust" && !st.failedFiles.has(s.file),
  );
  // Only rust-analyzer's answers name a macro call's items.
  st.symbols = symbols.filter((s) => !macroCallOf(s));
  st.files = new Set(
    st.ctx.files.filter((f) => f.module === "rust").map((f) => f.path),
  );
  // A list of its own: a kept setup empties its containers after each run.
  st.packages = [...(st.ctx.crates ?? crates(st.ctx.contextFiles, st.files))];
  st.byLocalKey = new Map(symbols.map((s) => [`${s.file}|${s.key}`, s]));

  for (const s of st.symbols)
    if (s.kind === "module" && !data(s).unit) {
      const k = `${s.file}|${str(data(s).moduleScope)}`;
      const list = st.moduleDeclarations.get(k) ?? [];
      list.push(s);
      st.moduleDeclarations.set(k, list);
    }
  st.units = new Map(
    st.symbols.filter((s) => data(s).unit).map((s) => [s.file, s]),
  );
}

/**
 * `root`, when given, is the crate the lookup runs in: a guessed module
 * placement of the same file in another crate (a `#[path]` hint from a
 * fuzz or test crate) does not make the item uncertain in this one.
 */
export const conditionsFor = (
  st: RustResolver,
  s: GraphSymbol | GraphLink,
  root?: string,
): string[] => {
  let conditions =
    st.moduleConditions.get(s.id) ?? ((data(s).conditions ?? []) as string[]);
  if (st.attributeContextReady)
    for (const gate of contextOf(st, s)?.implicit ?? [])
      if (
        !gate.explicit &&
        shadowFromParents(st, {
          name: gate.name,
          scope: gate.scope,
          file: s.file,
        })
      )
        conditions = conditions.filter((c) => c !== gate.condition);
      else if (!conditions.includes(gate.condition))
        conditions = [...conditions, gate.condition];
  if (data(s).macroPathCondition)
    conditions = [...conditions, str(data(s).macroPathCondition)];
  // One presence condition covers every semantic route, including textual
  // macro transfer and crate-root macro exports from guessed module files.
  // A marker an earlier pass stored was judged over every crate's places;
  // for one crate's lookup it is judged again over that crate's.
  if (st.attributeContextReady && root)
    conditions = conditions.filter((c) => c !== "?module-layout");
  if (
    st.attributeContextReady &&
    st.anyUnverifiedDirectory &&
    !conditions.includes("?module-layout") &&
    layoutPlaces(st, ownerPlace(st, s.file, str(data(s).scope)), root).some(
      (loc) => loc.directoryUnverified,
    )
  )
    conditions = [...conditions, "?module-layout"];
  // Always return a fresh canonical array, including module-file gates.
  const canonical =
    conditions.length < 2 ? conditions.slice() : [...new Set(conditions)];
  return contextOf(st, s)?.implicit.length ? canonical.sort() : canonical;
};

// Captured paths are lexical hints, never evidence about symlinks or
// rustc's special directory tracking for inner/inline path attributes.
export function plainModulePath(st: RustResolver, value: string): boolean {
  return (
    !!value &&
    !value.includes("\\") &&
    !/^(?:\/|[A-Za-z]:)/.test(value) &&
    value.split("/").every((part) => !!part && part !== "." && part !== "..")
  );
}

// The capture walks regular directories and omits symlinks. Leading
// parents ascend from the captured source directory without crossing an
// unchecked component. The literal suffix must name a captured file.
export function capturedParentModulePath(
  st: RustResolver,
  value: string,
  from: string,
): boolean {
  const suffix = value.replace(/^(?:\.\.\/)+/, "");
  if (suffix === value || !plainModulePath(st, suffix)) return false;
  const target = p.normalize(p.join(p.dirname(from), value));
  return target !== ".." && !target.startsWith("../") && st.files.has(target);
}

export function hintedFiles(st: RustResolver, names: string[]): string[] {
  const wanted = new Set(names);
  return [...st.files.keys()].filter(
    (file) =>
      wanted.has(p.basename(file)) ||
      (p.basename(file) === "mod.rs" &&
        wanted.has(p.basename(p.dirname(file)) + ".rs")),
  );
}

export function moduleDirectories(
  st: RustResolver,
  layout: Data,
  defaults: string[],
  base: string,
  inline: boolean,
): { directories: string[]; uncertain: boolean } {
  const paths = (layout.paths ?? []) as string[];
  if (!paths.length && !layout.pathOpaque)
    return { directories: defaults, uncertain: false };
  // These newly supported shapes lack a complete rustc directory model.
  // Keep locations only as hints; descendants also search captured filenames.
  return {
    directories: [
      ...new Set([
        ...defaults,
        ...paths.map((value) =>
          inline
            ? p.normalize(p.join(base, value))
            : p.dirname(p.join(base, value)),
        ),
      ]),
    ],
    uncertain: true,
  };
}
