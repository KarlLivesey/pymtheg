// SPDX-License-Identifier: MIT
// How each attribute name affects a Rust item: the one classification table
// that parsing and resolution share.
export type AttributeEffect = "inert" | "conditional" | "macro" | "opaque";
export type AttributeRule = {
  category: "builtin" | "prelude" | "tool";
  effect: AttributeEffect;
  condition?: string;
  shadowing?: "visible";
};
/** One classification table. Native shadow controls pin every builtin entry. */
export const attributeRules = new Map<string, AttributeRule>([
  ["allow", { category: "builtin", effect: "inert" }],
  ["automatically_derived", { category: "builtin", effect: "inert" }],
  ["cfg", { category: "builtin", effect: "conditional" }],
  ["cfg_attr", { category: "builtin", effect: "conditional" }],
  ["cold", { category: "builtin", effect: "inert" }],
  ["collapse_debuginfo", { category: "builtin", effect: "inert" }],
  ["coverage", { category: "builtin", effect: "inert" }],
  ["crate_name", { category: "builtin", effect: "inert" }],
  ["crate_type", { category: "builtin", effect: "inert" }],
  ["debugger_visualizer", { category: "builtin", effect: "inert" }],
  ["deny", { category: "builtin", effect: "inert" }],
  ["deprecated", { category: "builtin", effect: "inert" }],
  ["doc", { category: "builtin", effect: "inert" }],
  ["expect", { category: "builtin", effect: "inert" }],
  ["export_name", { category: "builtin", effect: "inert" }],
  ["feature", { category: "builtin", effect: "inert" }],
  ["forbid", { category: "builtin", effect: "inert" }],
  ["ignore", { category: "builtin", effect: "inert" }],
  ["inline", { category: "builtin", effect: "inert" }],
  ["instruction_set", { category: "builtin", effect: "inert" }],
  ["link", { category: "builtin", effect: "inert" }],
  ["link_name", { category: "builtin", effect: "inert" }],
  ["link_ordinal", { category: "builtin", effect: "inert" }],
  ["link_section", { category: "builtin", effect: "inert" }],
  ["macro_export", { category: "builtin", effect: "inert" }],
  ["macro_use", { category: "builtin", effect: "inert" }],
  ["must_use", { category: "builtin", effect: "inert" }],
  ["naked", { category: "builtin", effect: "inert" }],
  ["no_builtins", { category: "builtin", effect: "inert" }],
  ["no_core", { category: "builtin", effect: "inert" }],
  ["no_implicit_prelude", { category: "builtin", effect: "inert" }],
  ["no_link", { category: "builtin", effect: "inert" }],
  ["no_main", { category: "builtin", effect: "inert" }],
  ["no_mangle", { category: "builtin", effect: "inert" }],
  ["no_std", { category: "builtin", effect: "inert" }],
  ["non_exhaustive", { category: "builtin", effect: "inert" }],
  ["optimize", { category: "builtin", effect: "inert" }],
  ["panic_handler", { category: "builtin", effect: "inert" }],
  ["path", { category: "builtin", effect: "inert" }],
  ["proc_macro", { category: "builtin", effect: "macro" }],
  ["proc_macro_attribute", { category: "builtin", effect: "macro" }],
  ["proc_macro_derive", { category: "builtin", effect: "macro" }],
  ["recursion_limit", { category: "builtin", effect: "inert" }],
  ["repr", { category: "builtin", effect: "inert" }],
  ["should_panic", { category: "builtin", effect: "inert" }],
  ["target_feature", { category: "builtin", effect: "inert" }],
  ["track_caller", { category: "builtin", effect: "inert" }],
  ["type_length_limit", { category: "builtin", effect: "inert" }],
  ["used", { category: "builtin", effect: "inert" }],
  ["warn", { category: "builtin", effect: "inert" }],
  ["windows_subsystem", { category: "builtin", effect: "inert" }],
  ["test", { category: "prelude", effect: "conditional", condition: "test" }],
  ["bench", { category: "prelude", effect: "conditional", condition: "test" }],
  ["derive", { category: "prelude", effect: "inert", shadowing: "visible" }],
  [
    "global_allocator",
    { category: "prelude", effect: "inert", shadowing: "visible" },
  ],
  ["test_case", { category: "prelude", effect: "opaque" }],
  ["cfg_eval", { category: "prelude", effect: "opaque" }],
  ["cfg_accessible", { category: "prelude", effect: "opaque" }],
  ["rustfmt", { category: "tool", effect: "inert" }],
  ["clippy", { category: "tool", effect: "inert" }],
  ["diagnostic", { category: "tool", effect: "inert" }],
  ["miri", { category: "tool", effect: "inert" }],
  ["rust_analyzer", { category: "tool", effect: "inert" }],
]);
/**
 * E4: whether a scope's bindings shadow an attribute head. A written binding
 * does. A macro-expanded one cannot: rustc rejects an expanded name that
 * competes with the tool or standard prelude binding (E0659). A
 * `#[macro_use]` import fills the macro_use prelude, which a prelude head
 * meets first, except for the two heads only captured bindings shadow.
 */
export function attributeBindingShadows(
  name: string,
  visible: boolean,
  macroUse: boolean,
): boolean {
  const rule = attributeRules.get(name.split("::")[0]!);
  return (
    visible ||
    (rule?.category === "prelude" && rule.shadowing !== "visible" && macroUse)
  );
}
export type MacroUseImport = { crate: string; names: string[] | null };
export function attributeEffect(
  name: string,
  shadowed = false,
): AttributeEffect {
  const head = name.split("::")[0]!,
    rule = attributeRules.get(name.includes("::") ? head : name);
  if (
    !rule ||
    (name.includes("::") && rule.category !== "tool") ||
    (rule.category === "tool" && !name.includes("::")) ||
    (rule.category !== "builtin" && shadowed)
  )
    return "opaque";
  return rule.effect;
}
export const inertAttributes = new Set(
  [...attributeRules]
    .filter(([, r]) => r.effect === "inert" && r.category !== "tool")
    .map(([n]) => n),
);
export const conditionalAttributes = new Map(
  [...attributeRules]
    .filter(([, r]) => r.condition)
    .map(([n, r]) => [n, r.condition!]),
);
export const macroDefinitionAttributes = new Set(
  [...attributeRules].filter(([, r]) => r.effect === "macro").map(([n]) => n),
);
export const knownAttributeName = (name: string, shadowed = false) =>
  attributeEffect(name, shadowed) !== "opaque";
