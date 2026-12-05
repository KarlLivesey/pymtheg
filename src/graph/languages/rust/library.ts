// SPDX-License-Identifier: MIT
import type { LibraryTarget } from "../../types.js";
import type { Crate, MacroRegistry } from "./cargo.js";
import type { DependencyReader } from "./dependency-source.js";
import { sourceMeanings, type SourceRef } from "./library-registry.js";
import {
  allocImportTypes,
  constructors,
  coreImportTypes,
  preludeDerives,
  standardBangExports,
  standardModules,
  standardTypes,
  standardValues,
  stdImportTypes,
  traitMembers,
  variants,
} from "./library-std.js";

export { preludePath, sharedCorePrelude } from "./library-std.js";

export type LibraryUnit = Omit<LibraryTarget, "evidence" | "symbol">;
type RegistryRelease = {
  version?: string;
  requirement?: string;
  features?: readonly string[];
  macroRegistry?: MacroRegistry;
};
export type LibraryPath = {
  unit: LibraryUnit;
  parts: string[];
  registry?: readonly RegistryRelease[];
  imported?: boolean;
  namedImport?: boolean;
  /** The crate's locked source, when it was read (dependency-source.ts). */
  source?: SourceRef;
};

export const sysroot = new Set(["std", "core", "alloc", "proc_macro", "test"]);

export function dependencyUnit(
  crate: Crate,
  name: string,
  conditions: string[],
  possible: (conditions: string[]) => boolean,
  implies: (conditions: string[], condition: string) => boolean,
  probe = false,
  reader?: DependencyReader,
): Omit<LibraryPath, "parts"> | undefined {
  if ((!crate.libraryDependencyGraphKnown && !probe) || sysroot.has(name))
    return;
  const edges = (crate.dependencies ?? []).filter(
    (edge) =>
      edge.name === name && possible([...conditions, ...edge.conditions]),
  );
  const unit = edges[0]?.packageName;
  const present = edges.filter((edge) =>
    edge.conditions.every((condition) => implies(conditions, condition)),
  );
  if (
    !unit ||
    edges.some(
      (edge) => (edge.manifest && !probe) || edge.packageName !== unit,
    ) ||
    !(probe ? edges : present).some((edge) => !edge.manifest)
  )
    return;
  const { libraryVersion: version, libraryVersionSource: versionSource } =
    edges[0]!;
  const sourceKey = edges[0]!.sourceKey;
  return {
    ...(reader &&
    sourceKey &&
    edges.every((edge) => edge.sourceKey === sourceKey)
      ? { source: { key: sourceKey, reader } }
      : {}),
    unit: {
      ecosystem: "cargo",
      unit,
      ...(version &&
      versionSource &&
      edges.every(
        (edge) =>
          edge.libraryVersion === version &&
          edge.libraryVersionSource === versionSource,
      )
        ? { version, versionSource }
        : {}),
    },
    registry: edges.map((edge) => {
      // Cargo unifies features for the same locked registry package. A
      // conditional edge can add features only where its activation is known.
      const active =
        edge.registryVersion && edge.macroRegistry
          ? [
              edge,
              ...present.filter(
                (other) =>
                  other !== edge &&
                  other.macroRegistry &&
                  other.registryVersion === edge.registryVersion,
              ),
            ]
          : [edge];
      const features =
        active.length === 1
          ? edge.features
          : active.flatMap((other) => other.features ?? []);
      return {
        ...(edge.registryVersion !== undefined
          ? { version: edge.registryVersion }
          : edge.registryRequirement !== undefined
            ? { requirement: edge.registryRequirement }
            : {}),
        ...(features ? { features } : {}),
        ...(edge.macroRegistry ? { macroRegistry: edge.macroRegistry } : {}),
      };
    }),
  };
}

export type ExportNamespace =
  | "type"
  | "value"
  | "type-value"
  | "type-derive"
  | "bang"
  | "derive"
  | "attribute"
  | "multiple";

/**
 * A registry crate's macro source is fixed published text when Cargo takes
 * the crate and every package it depends on from the registry, and no
 * captured Cargo config in the checkout replaces the crate.
 */
export function cargoMacroSourceKnown(path: LibraryPath): boolean {
  return (
    !!path.registry?.length &&
    path.registry.every(
      ({ macroRegistry }) =>
        !!macroRegistry?.facade && macroRegistry.registryOnly,
    )
  );
}

/**
 * C-24: a registry dependency whose registry source is not verified, for
 * example because a captured Cargo config replaces it. The names it exports
 * may not be the registry release's.
 */
export function cargoCrateReplaced(path: LibraryPath): boolean {
  return !!path.registry?.some(
    ({ version, requirement, macroRegistry }) =>
      (version !== undefined || requirement !== undefined) &&
      !macroRegistry?.facade,
  );
}

/** Known macro facets for the expansion-time probe. */
export function scopeMacroExport(
  path: LibraryPath,
): ExportNamespace | undefined {
  return exportNamespace(path);
}

/**
 * The namespace of a std, core, alloc or proc_macro export. A registry
 * crate's exports are not known without reading its source, so they stay
 * unknown.
 */
export function exportNamespace(
  path: LibraryPath,
): ExportNamespace | undefined {
  const {
    unit: { ecosystem, unit },
    parts,
  } = path;
  const name = parts.join("::");
  if (ecosystem === "cargo") return path.source && sourceNamespace(path);
  if (
    unit === "proc_macro" &&
    [
      "TokenStream",
      "TokenTree",
      "Span",
      "Group",
      "Ident",
      "Punct",
      "Literal",
    ].includes(name)
  )
    return "type";
  if (!["std", "core", "alloc"].includes(unit)) return;
  if (
    parts.at(-1) &&
    preludeDerives.get(parts.at(-1)!) === parts[0] &&
    parts.length === 2
  )
    return "multiple";
  if (parts.length === 1 && standardBangExports.get(unit)?.has(name))
    return standardModules.get(unit)?.has(name) ? "multiple" : "bang";
  if (
    ["std", "core"].includes(unit) &&
    ["arch::asm", "arch::global_asm", "arch::naked_asm"].includes(name)
  )
    return "bang";
  if (name === "num::Wrapping") return "type-value";
  if (standardTypes.has(name) || standardModules.get(unit)?.has(name))
    return "type";
  if (standardValues.has(name) || variants.has(name)) return "value";
}

/**
 * The namespace of a dependency export read from the crate's source: its
 * items, modules and macros, under any re-export.
 */
function sourceNamespace(path: LibraryPath): ExportNamespace | undefined {
  const meanings = sourceMeanings(path.source!, path.parts);
  if (!meanings) return;
  const kinds = new Set<string>(
    [...meanings.atoms].map((atom) =>
      atom === "module"
        ? "type"
        : atom === "macro_rules" || atom === "std-macro" || atom === "proc-bang"
          ? "bang"
          : atom === "proc-derive"
            ? "derive"
            : atom === "proc-attribute"
              ? "attribute"
              : atom,
    ),
  );
  const only = (...expected: string[]) =>
    kinds.size === expected.length && expected.every((kind) => kinds.has(kind));
  if (kinds.size === 1) return [...kinds][0] as ExportNamespace;
  if (only("type", "value")) return "type-value";
  if (only("type", "derive")) return "type-derive";
  return "multiple";
}

/** A dependency path whose prefix the crate's source shows is a module. */
function sourceModulePrefix(path: LibraryPath): boolean {
  const meanings = path.source
    ? sourceMeanings(path.source, path.parts.slice(0, -1))
    : undefined;
  return !!meanings && [...meanings.atoms].every((atom) => atom === "module");
}

export function permitsNamespace(
  kind: ExportNamespace | undefined,
  namespace: string,
): boolean {
  if (!kind || kind === "multiple" || namespace === "any") return true;
  if (namespace === "type" || namespace === "importType")
    return kind === "type" || kind === "type-value" || kind === "type-derive";
  if (namespace === "value") return kind === "value" || kind === "type-value";
  if (namespace === "macro")
    return (
      kind === "bang" ||
      kind === "derive" ||
      kind === "type-derive" ||
      kind === "attribute"
    );
  return true;
}

export function importExportNamespace(
  path: LibraryPath,
): ExportNamespace | undefined {
  const known = exportNamespace(path);
  if (known) return known;
  const name = path.parts.join("::");
  const unit = path.unit.unit;
  if (path.unit.ecosystem === "rust-std") {
    if (
      ((unit === "std" || unit === "core") && coreImportTypes.has(name)) ||
      ((unit === "std" || unit === "alloc") && allocImportTypes.has(name)) ||
      (unit === "std" && stdImportTypes.has(name))
    )
      return "type";
  }
}

export function librarySymbol(path: LibraryPath, flavor?: string): string {
  const name = path.parts.join("::");
  if (flavor === "bang") return `${name}!`;
  if (flavor === "derive") return `#[derive(${name})]`;
  if (flavor === "attribute") return `#[${name}]`;
  return name;
}

export function valuePathKind(
  path: LibraryPath,
): "export" | "variant" | "owner" | undefined {
  // Stable imports can name ordinary exports and enum variants. They cannot
  // import an inherent or trait method as a free value.
  if (path.parts.length === 1 || path.namedImport) return "export";
  const prefix = path.parts.slice(0, -1).join("::");
  const key = path.parts.join("::");
  if (path.unit.ecosystem === "cargo")
    return sourceModulePrefix(path) ? "export" : undefined;
  if (standardModules.get(path.unit.unit)?.has(prefix)) return "export";
  if (variants.has(key)) return "variant";
  if (constructors.has(key) || traitMembers.has(key)) return "owner";
}

export function sameLibraryPath(a: LibraryPath, b: LibraryPath): boolean {
  return (
    a.unit.ecosystem === b.unit.ecosystem &&
    a.unit.unit === b.unit.unit &&
    a.unit.version === b.unit.version &&
    a.unit.versionSource === b.unit.versionSource &&
    a.parts.join("::") === b.parts.join("::") &&
    a.imported === b.imported &&
    a.namedImport === b.namedImport &&
    a.source?.key === b.source?.key &&
    JSON.stringify(a.registry) === JSON.stringify(b.registry)
  );
}
