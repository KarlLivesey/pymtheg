// SPDX-License-Identifier: MIT
/** The design language's built-in type names: one list for the checker and
 * for everything that writes or offers design types (the record model,
 * Studio's interface builder). No imports, so a browser bundle can read it. */

/** The scalar built-in types, usable by name alone. */
export const primitiveTypeNames = [
  "Int",
  "Nat",
  "Bool",
  "String",
  "Unit",
  "Duration",
] as const;
/** Every built-in type name: no declaration may take one. */
export const builtinTypeNames: readonly string[] = [
  ...primitiveTypeNames,
  "List",
  "Result",
];
