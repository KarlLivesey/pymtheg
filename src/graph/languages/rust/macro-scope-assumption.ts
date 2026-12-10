// SPDX-License-Identifier: MIT
/**
 * The assumption Rust macro scoping may rest on, kept apart from the scoping
 * so a reader that only describes assumptions loads no language code.
 */
export const macroScopeAssumption = "rust-external-macro-name";
export const macroScopeAssumptionText =
  "External function-like macros must receive an item-name identifier. We assume external expansions introduce only names present in their input or, for derives and attributes, names built from whole case-insensitive components of input item names.";
