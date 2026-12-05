// SPDX-License-Identifier: MIT
export { isScopeNeutralMacro } from "./macro-rules-tokens.js";
import type { GraphLink, GraphSymbol } from "../../types.js";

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
 * Whether an external macro may be assumed to introduce only names from its
 * input. Some crates build identifiers or read files, and only a crate's own
 * source can show which. The source-only graph does not read dependency
 * sources, so no external macro qualifies.
 */
export const canAssumeMacroScope = (): boolean => false;
