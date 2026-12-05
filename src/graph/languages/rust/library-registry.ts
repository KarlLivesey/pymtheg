// SPDX-License-Identifier: MIT
/** Catalogued registry facades: their macro facets and audited import types. */
import type { ExportNamespace, LibraryPath } from "./library.js";
import {
  auditedMacro,
  compatibleRelease,
  compatibleRequirement,
} from "./macro-catalog.js";

type RegistryMacro = {
  names: readonly string[];
  namespace: "bang" | "derive" | "attribute" | "type-derive";
  families: readonly string[];
  implementation?: string;
};

// Published macro facets and the implementing packages behind re-exports.
const registryMacros: Record<string, readonly RegistryMacro[]> = {
  tokio: [
    {
      names: ["main", "test"],
      namespace: "attribute",
      families: ["1.0.0"],
      implementation: "tokio-macros",
    },
    {
      names: ["select"],
      namespace: "bang",
      families: ["1.0.0"],
    },
  ],
  serde: [
    {
      names: ["Serialize", "Deserialize"],
      namespace: "derive",
      families: ["1.0.0"],
      implementation: "serde_derive",
    },
  ],
  clap: [
    {
      names: ["Parser", "Args", "Subcommand", "ValueEnum"],
      namespace: "derive",
      families: ["4.0.0"],
      implementation: "clap_derive",
    },
  ],
  rstest: [
    {
      names: ["rstest", "fixture"],
      namespace: "attribute",
      families: ["0.28.0"],
      implementation: "rstest_macros",
    },
  ],
  thiserror: [
    {
      names: ["Error"],
      namespace: "derive",
      families: ["1.0.0", "2.0.0"],
      implementation: "thiserror-impl",
    },
  ],
  defmt: [
    {
      names: ["Format"],
      namespace: "type-derive",
      families: ["1.0.1"],
      implementation: "defmt-macros",
    },
  ],
  derive_builder: [
    {
      names: ["Builder"],
      namespace: "derive",
      families: ["0.20.0"],
      implementation: "derive_builder_macro",
    },
  ],
  serde_with: [
    {
      names: ["serde_as"],
      namespace: "attribute",
      families: ["3.0.0"],
      implementation: "serde_with_macros",
    },
  ],
  schemars: [
    {
      names: ["JsonSchema"],
      namespace: "derive",
      families: ["0.8.0", "1.0.0"],
      implementation: "schemars_derive",
    },
  ],
  "pin-project": [
    {
      names: ["pin_project", "pinned_drop"],
      namespace: "attribute",
      families: ["1.0.0"],
      implementation: "pin-project-internal",
    },
  ],
  "pin-project-lite": [
    { names: ["pin_project"], namespace: "bang", families: ["0.2.0"] },
  ],
  bitflags: [{ names: ["bitflags"], namespace: "bang", families: ["2.0.0"] }],
  syn: [
    {
      names: ["parse_macro_input"],
      namespace: "bang",
      families: ["1.0.0", "2.0.0", "3.0.0"],
    },
  ],
  slotmap: [
    { names: ["new_key_type"], namespace: "bang", families: ["1.0.0"] },
  ],
  digest: [
    {
      names: ["new_test", "hash_serialization_test"],
      namespace: "bang",
      families: ["0.11.0"],
    },
  ],
};

function registryMacro(path: LibraryPath): RegistryMacro | undefined {
  const unit = path.unit.unit;
  const name = path.parts.join("::");
  return Object.hasOwn(registryMacros, unit)
    ? registryMacros[unit]!.find((entry) => entry.names.includes(name))
    : undefined;
}

export function cargoMacroSourceKnown(path: LibraryPath): boolean {
  const spec = registryMacro(path);
  const implementation = spec?.implementation;
  const direct =
    spec?.families.some((family) => registryFamily(path, family)) ||
    path.registry?.every(({ version, requirement }) =>
      auditedMacro(path.unit.unit, version, path.parts.join("::"), requirement),
    );
  return (
    !!path.registry?.length &&
    path.registry.every(
      ({ macroRegistry }) =>
        !!macroRegistry?.facade &&
        (implementation
          ? macroRegistry.implementations.includes(implementation) ||
            // C-24: an unlocked requirement inside the catalogued release
            // family resolves the facade's own dependency from the registry.
            (!!direct &&
              !!macroRegistry.unlocked &&
              !macroRegistry.unlocked.excluded.includes(implementation))
          : !!direct || macroRegistry.registryOnly),
    )
  );
}

/**
 * C-24: which crate's macro a name is. A registry facade's re-export is fixed
 * published text, so in compiling code the name is the facade's export
 * whichever source supplies the crate behind it; only what that macro
 * expands to depends on the implementing crate (`cargoMacroSourceKnown`).
 */
export function cargoMacroFacadeKnown(path: LibraryPath): boolean {
  return (
    !!path.registry?.length &&
    path.registry.every(({ macroRegistry }) => !!macroRegistry?.facade)
  );
}

export function cargoMacroReexport(path: LibraryPath): boolean {
  return registryMacro(path)?.implementation !== undefined;
}

export function macroNamespace(path: LibraryPath): ExportNamespace | undefined {
  if (!cargoMacroSourceKnown(path)) return;
  const spec = registryMacro(path);
  if (spec?.families.some((family) => registryFamily(path, family))) {
    if (["serde", "clap"].includes(path.unit.unit))
      return path.registry?.every(({ features }) =>
        features?.includes("derive"),
      )
        ? "multiple"
        : undefined;
    return spec.namespace;
  }
  if (
    path.registry?.every(({ version, requirement }) =>
      auditedMacro(path.unit.unit, version, path.parts.join("::"), requirement),
    )
  )
    return "bang";
}

export function registryFamily(
  path: LibraryPath,
  audited: string,
  minimum = audited,
): boolean {
  return (
    !!path.registry?.length &&
    path.registry.every(({ version, requirement }) =>
      version === undefined
        ? compatibleRequirement(audited, requirement, minimum)
        : compatibleRelease(audited, version, minimum),
    )
  );
}

// For imports only, use the audited namespace of these exact registry
// releases. The emitted symbol is their public spelling through the facade.
export const registryImportTypes = new Map([
  ["bytes@1.11.1", new Set(["Buf", "BufMut", "Bytes", "BytesMut"])],
  ["bytes@1.12.1", new Set(["Buf", "BufMut", "Bytes", "BytesMut"])],
  [
    "actix-service@2.0.3",
    new Set([
      "boxed",
      "IntoService",
      "IntoServiceFactory",
      "Service",
      "ServiceFactory",
    ]),
  ],
  [
    "ropey@1.6.1",
    new Set(["iter", "Rope", "RopeBuilder", "RopeSlice", "str_utils"]),
  ],
]);
