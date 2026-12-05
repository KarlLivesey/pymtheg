// SPDX-License-Identifier: MIT
export { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import type { GraphLink, GraphSymbol } from "../../types.js";
import { crateSource } from "./dependency-source.js";
import { sourceMacros, type SourceRef } from "./library-registry.js";
import { isScopeNeutralMacro } from "./macro-rules-tokens.js";

export type MacroScopeBlocker = {
  kind:
    | "derive"
    | "attribute"
    | "external-item"
    | "local-item"
    | "block"
    | "other";
  name: string;
  construct?: string;
  definition?: GraphSymbol;
  origin?: { file: string; start: number; scope: string; cause?: string };
};

export type MacroScopeAudit = {
  includes(link: GraphLink): boolean;
  blocked(link: GraphLink, blockers: readonly MacroScopeBlocker[]): void;
};

export const macroScopeAssumption = "rust-external-macro-name";
export const macroScopeAssumptionText =
  "External function-like macros must receive an item-name identifier. We assume external expansions introduce only names present in their input or, for derives and attributes, names built from whole case-insensitive components of input item names.";

export type MacroScopeMode = "baseline" | "proven" | "assumed";

export type MacroScopeEffect = {
  /** Names this invocation can introduce in the surrounding scope. */
  names: ReadonlySet<string>;
  /** Delimited case-folded component sequences of input item names. */
  derivedNames?: ReadonlySet<string>;
  /** The bound depends on the contract for an uncaptured macro's output. */
  assumed?: true;
  /** First segments that must still denote the macros inspected here. */
  lookups?: ReadonlySet<string>;
};

export function identifierComponents(name: string): string {
  const separated = name
    .replace(/([\p{Lu}])([\p{Lu}][\p{Ll}])/gu, "$1_$2")
    .replace(/([\p{Ll}\p{Nd}])(\p{Lu})/gu, "$1_$2")
    .toLowerCase()
    .split("_")
    .filter(Boolean)
    .join("_");
  return separated ? `_${separated}_` : "";
}

/**
 * The names a dependency's `macro_rules!` invocation can introduce where it
 * is invoked, read from the macro's locked source (dependency-source.ts):
 * each definition's emitted item names, the input's names when an arm can
 * bind one, and the same for every macro its arms invoke. A `$crate` path
 * is read in the dependency; any other path is checked at the call site by
 * `neutralAtCall`. Undefined when any of that is not known.
 */
export function dependencyMacroScope(
  source: SourceRef,
  parts: readonly string[],
  neutralAtCall: (path: string) => boolean,
): { names: Set<string>; takesName: boolean; implOnly: boolean } | undefined {
  const names = new Set<string>();
  let takesName = false;
  let implOnly = true;
  const seen = new Set<string>();
  const visit = (ref: SourceRef, path: readonly string[], depth: number) => {
    if (depth > 16) return false;
    const origins = sourceMacros(ref, path);
    if (!origins) return false;
    for (const origin of origins) {
      if (origin.kind === "std") {
        if (!isScopeNeutralMacro(origin.path)) return false;
        continue;
      }
      const id = `${origin.key}!${origin.name}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const crate = crateSource(ref.reader, origin.key);
      const definitions = crate?.macroProfiles?.get(origin.name);
      if (!definitions?.length) return false;
      for (const { scope, nested } of definitions) {
        if (scope.opaque) return false;
        for (const name of scope.names) names.add(name);
        takesName ||= scope.inputCanBind;
        implOnly &&= !!scope.implOnly;
        for (const call of nested) {
          const segments = call.replace(/^::/, "").split("::");
          if (segments[0] === "$crate") {
            if (
              !visit(
                { key: origin.key, reader: ref.reader },
                segments.slice(1),
                depth + 1,
              )
            )
              return false;
          } else if (!neutralAtCall(call)) return false;
        }
      }
    }
    return true;
  };
  return visit(source, parts, 0) ? { names, takesName, implOnly } : undefined;
}
