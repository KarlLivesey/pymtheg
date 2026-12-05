// SPDX-License-Identifier: MIT
import type { LibraryTarget } from "../../types.js";
import type { Crate, MacroRegistry } from "./cargo.js";
import { auditedMacro } from "./macro-catalog.js";
import {
  macroNamespace,
  registryFamily,
  registryImportTypes,
} from "./library-registry.js";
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

export {
  cargoMacroFacadeKnown,
  cargoMacroReexport,
  cargoMacroSourceKnown,
} from "./library-registry.js";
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
};

export const sysroot = new Set(["std", "core", "alloc", "proc_macro", "test"]);

export function dependencyUnit(
  crate: Crate,
  name: string,
  conditions: string[],
  possible: (conditions: string[]) => boolean,
  implies: (conditions: string[], condition: string) => boolean,
  probe = false,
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
  return {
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

/** Known macro facets for the expansion-time probe. */
export function scopeMacroExport(
  path: LibraryPath,
): ExportNamespace | undefined {
  return path.unit.ecosystem === "cargo"
    ? (macroNamespace(path) ?? exportNamespace(path))
    : exportNamespace(path);
}

export function exportNamespace(
  path: LibraryPath,
): ExportNamespace | undefined {
  const {
    unit: { ecosystem, unit },
    parts,
  } = path;
  const name = parts.join("::");
  if (ecosystem === "cargo") {
    if (
      auditedMacro(
        unit,
        path.registry?.[0]?.version,
        name,
        path.registry?.[0]?.requirement,
      ) ||
      (unit === "thiserror" && name === "Error") ||
      (unit === "syn" && name === "parse_macro_input") ||
      (unit === "tokio" && ["test", "main"].includes(name))
    )
      return macroNamespace(path);
    if (
      unit === "regex-automata" &&
      name === "meta::Regex" &&
      registryFamily(path, "0.4.0")
    )
      return "type";
    if (
      unit === "serde" &&
      registryFamily(path, "1.0.0") &&
      /^(?:(?:de|ser)(?:::(?:Error|Visitor|SeqAccess|MapAccess|EnumAccess|VariantAccess|DeserializeSeed|SerializeSeq|SerializeMap|SerializeStruct|SerializeTuple|SerializeTupleStruct|SerializeTupleVariant|SerializeStructVariant|Impossible|Unexpected))?|Serializer|Deserializer)$/.test(
        name,
      )
    )
      return "type";
    if (
      unit === "serde_test" &&
      name === "Token" &&
      registryFamily(path, "1.0.0")
    )
      return "type";
    if (
      unit === "proc-macro2" &&
      /^(?:TokenStream|TokenTree|Span|Group|Ident|Punct|Literal|Delimiter|Spacing)$/.test(
        name,
      ) &&
      registryFamily(path, "1.0.0")
    )
      return "type";
    if (
      unit === "syn" &&
      (registryFamily(path, "1.0.0") || registryFamily(path, "2.0.0"))
    ) {
      if (name === "parse") return "multiple";
      if (
        /^(?:punctuated|spanned|Ident|Type|Path|Expr|Item|DeriveInput|Attribute|Field|Fields|Generics|Visibility|Result|Error)$/.test(
          name,
        )
      )
        return "type";
    }
    return;
  }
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
  } else if (
    path.registry?.length &&
    path.registry.every(
      ({ version, macroRegistry }) =>
        version &&
        macroRegistry &&
        registryImportTypes.get(`${unit}@${version}`)?.has(name),
    )
  ) {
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
  if (path.unit.ecosystem === "cargo") return;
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
    JSON.stringify(a.registry) === JSON.stringify(b.registry)
  );
}
