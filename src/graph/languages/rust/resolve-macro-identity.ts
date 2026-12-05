// SPDX-License-Identifier: MIT
/** Which macro an attribute or bang invocation names. */
import type { GraphSymbol } from "../../types.js";
import type { Crate } from "./cargo.js";
import {
  exportNamespace,
  type LibraryPath,
  permitsNamespace,
  preludePath,
  scopeMacroExport,
  sysroot,
} from "./library.js";
import { data } from "./resolve-common.js";
import { dependencyLookup, find } from "./resolve-find.js";
import type { RustResolver } from "./resolve-state.js";
import type { Found, Namespace, Place } from "./resolve-types.js";

export function indexAttributeSites(st: RustResolver) {
  for (const l of st.ctx.links) {
    const d = data(l);
    // The parser records the attribute's start with every flavor.
    if (!d.libraryMacroFlavor || typeof d.libraryAttributeStart !== "number")
      continue;
    const key = `${l.file}|${d.libraryAttributeStart}`;
    const sites = st.attributesByStart.get(key) ?? [];
    sites.push(l);
    st.attributesByStart.set(key, sites);
  }
}

export const hasScopeGlob = (
  st: RustResolver,
  loc: Place,
  scope: string,
): boolean => {
  for (;;) {
    if (st.importsByScope.get(`${loc.file}|${scope}`)?.globs.length)
      return true;
    if (!scope || scope === loc.local) return false;
    scope = scope.includes("::") ? scope.slice(0, scope.lastIndexOf("::")) : "";
  }
};

export function macroIdentityKey(st: RustResolver): string | boolean {
  return st.macroIdentityFlavor
    ? `${Number(st.macroIdentityProbe)}:${st.macroIdentityFlavor}:${st.macroIdentityPrelude ?? ""}`
    : st.expansionLookup
      ? `${Number(st.macroIdentityProbe)}:expansion:${st.expansionPrelude ?? ""}`
      : st.macroIdentityProbe;
}

export function macroIdentityAccepts(
  st: RustResolver,
  symbol: GraphSymbol,
  ns: Namespace,
): boolean {
  if (!st.macroIdentityFlavor || ns !== "macro") return true;
  if (data(symbol).namespaceUnverified) return true;
  if (data(symbol).macroRules) return st.macroIdentityFlavor === "bang";
  const kinds = data(symbol).procMacroKinds as string[] | undefined;
  return (
    !kinds?.length ||
    kinds.some((kind) =>
      st.macroIdentityFlavor === "bang"
        ? kind === "proc_macro"
        : kind !== "proc_macro",
    )
  );
}

export function macroIdentityPermits(
  st: RustResolver,
  path: LibraryPath,
  ns: Namespace,
): boolean {
  const exported = lookupExportNamespace(st, path);
  if (!permitsNamespace(exported, ns)) return false;
  if (!st.macroIdentityFlavor || ns !== "macro") return true;
  if (exported === "bang") return st.macroIdentityFlavor === "bang";
  if (
    exported === "derive" ||
    exported === "type-derive" ||
    exported === "attribute" ||
    standardDerivePath(st, path)
  )
    return st.macroIdentityFlavor === "attribute";
  return true;
}

export function lookupExportNamespace(st: RustResolver, path: LibraryPath) {
  return st.macroIdentityFlavor
    ? scopeMacroExport(path)
    : exportNamespace(path);
}

export function macroGlobHasOuterBinding(
  st: RustResolver,
  name: string,
  rest: readonly string[],
  loc: Place,
  seen: Set<string>,
  accessFrom: Place,
): boolean {
  if (
    (!st.macroIdentityFlavor && !st.expansionLookup) ||
    loc.libraryModuleMember
  )
    return false;
  // Rust rejects a glob-supplied macro path segment that competes with an
  // outer binding (E0659). The exception applies to lexical lookup only.
  // In particular `self::Name` and an imported module's members still need
  // their globs, and a Cargo edge must be available in this configuration.
  if (!rest.length)
    return (
      name ===
        (st.macroIdentityFlavor
          ? st.macroIdentityPrelude
          : st.expansionPrelude) && !st.activeMacroImports.length
    );
  return provenExternPreludeCrate(st, name, loc, seen, accessFrom);
}

/**
 * A `use` path whose lexical head could name an extern-prelude crate. Only
 * such heads are keyed apart from ordinary lookups of the same path.
 */
export function mayNameExternCrate(
  st: RustResolver,
  path: string,
  crate: Place["crate"],
): boolean {
  if (/^(?:::|\$extern::|(?:crate|self|super)(?:::|$))/.test(path))
    return false;
  const head = path.split("::")[0]!;
  return (
    crate.deps.has(head) ||
    sysroot.has(head) ||
    !!crate.dependencies?.some((edge) => edge.name === head)
  );
}

export function useHeadHasOuterBinding(
  st: RustResolver,
  name: string,
  headNs: Namespace,
  loc: Place,
  seen: Set<string>,
): boolean {
  // During import resolution rustc also rejects a glob-supplied name that
  // competes with a different extern-prelude crate (E0659, glob vs outer),
  // and a reexport of the same crate resolves alike. So the head of a
  // lexical `use` path never comes from a glob when it names a proven
  // dependency crate. Extern-prelude crates bind only the type namespace.
  if (headNs !== "type" && headNs !== "importType") return false;
  return (
    !loc.libraryModuleMember &&
    provenExternPreludeCrate(st, name, loc, seen, loc)
  );
}

/**
 * Whether a module glob in this crate could reach a file that failed to
 * parse: one in the crate itself or in a checkout crate it depends on. The
 * use-head shortcut skips globs on the strength of E0659, which holds only
 * for code that can be read, so it applies only when this is false; the
 * full glob lookup otherwise reports the failed file.
 */
export function globsMayReachFailedFile(
  st: RustResolver,
  crate: Crate,
): boolean {
  let reached = st.failedReach.get(crate.root);
  if (reached !== undefined) return reached;
  if (!st.failedFiles.size) reached = false;
  else {
    st.failedRoots ??= new Set(
      st.places
        .filter((p) => st.failedFiles.has(p.file))
        .map((p) => p.crate.root),
    );
    const visited = new Set<string>();
    const pending = [crate];
    reached = false;
    while (pending.length && !reached) {
      const next = pending.pop()!;
      if (visited.has(next.root)) continue;
      visited.add(next.root);
      reached = st.failedRoots.has(next.root);
      for (const manifest of [
        ...next.deps.values(),
        ...(next.dependencies ?? []).map((edge) => edge.manifest),
      ])
        pending.push(...(st.packagesByManifest.get(manifest) ?? []));
    }
  }
  st.failedReach.set(crate.root, reached);
  return reached;
}

/** A lexical head that names exactly one proven extern-prelude crate. */
export function provenExternPreludeCrate(
  st: RustResolver,
  name: string,
  loc: Place,
  seen: Set<string>,
  accessFrom: Place,
): boolean {
  if (
    !loc.crate.edition ||
    loc.crate.edition === "2015" ||
    loc.noImplicitPrelude
  )
    return false;
  const outer = dependencyLookup(
    st,
    name,
    [],
    loc,
    "type",
    seen,
    true,
    accessFrom,
    false,
  );
  return (
    outer.complete &&
    !outer.failedFiles?.length &&
    (!!outer.library || outer.symbols.length === 1)
  );
}

export function standardDerivePath(
  st: RustResolver,
  path: LibraryPath,
): boolean {
  const { unit, parts } = path;
  return (
    unit.ecosystem === "rust-std" &&
    ["std", "core"].includes(unit.unit) &&
    parts.length === 2 &&
    preludePath(parts[1]!, "2015", "derive")?.[0] === parts[0]
  );
}

export function probeMacroBinding(
  st: RustResolver,
  path: string,
  loc: Place,
  scope: string,
  flavor: "attribute" | "bang",
  namespace: "macro" | "type",
  prelude?: string,
  checkExpansionScopes = false,
): Found {
  st.macroIdentityProbe = !checkExpansionScopes;
  st.macroIdentityFlavor = flavor;
  st.macroIdentityPrelude = prelude;
  st.libraryLookup = true;
  try {
    return find(st, path, loc, scope, namespace);
  } finally {
    st.macroIdentityPrelude = undefined;
    st.macroIdentityFlavor = undefined;
    st.macroIdentityProbe = false;
    st.libraryLookup = false;
  }
}

export function hasNoMacroBinding(st: RustResolver, found: Found): boolean {
  return (
    found.complete &&
    !found.bound &&
    !found.symbols.length &&
    !found.library &&
    !found.possibleImportNames?.length &&
    !found.failedFiles?.length
  );
}
