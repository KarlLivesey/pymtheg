// SPDX-License-Identifier: MIT
// Which kinds of code can be what a record of the plan is planned as.

/** Graph symbol kinds (any language) that can carry each planned code kind.
 * A function may be a method or a function-valued constant or variable. */
const fitting: Record<string, readonly string[]> = {
  module: ["module", "package", "file", "namespace"],
  type: [
    "struct",
    "class",
    "enum",
    "type",
    "alias",
    "union",
    "interface",
    "trait",
  ],
  interface: ["interface", "trait"],
  function: ["function", "method", "constant", "const", "variable", "var"],
  method: ["method", "function", "getter", "setter", "constructor", "property"],
  field: ["field", "property", "variant", "enum-member"],
  constant: ["const", "constant", "static", "var", "variable", "enum-member"],
};

/** Whether a plan kind names code (a module, type, function…). */
export const namesCode = (planKind: string) => Object.hasOwn(fitting, planKind);

/** Can a symbol of this graph kind carry a record of this plan kind? Always
 * for kinds that do not name code (requirement, decision, …). */
export function kindFits(planKind: string | undefined, symbolKind: string) {
  const kinds = planKind === undefined ? undefined : fitting[planKind];
  return !kinds || kinds.includes(symbolKind);
}
