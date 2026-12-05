// SPDX-License-Identifier: MIT
// C-10 local references: a name that means a binding of the enclosing
// function, or a generic parameter of an enclosing item.
import type { Node } from "web-tree-sitter";
import type { Json } from "../../types.js";
import type { AttributeAnalysis } from "./parse-attributes.js";
import type { Bindings } from "./parse-bindings.js";
import { compact, field, kinds, span } from "./parse-syntax.js";

const itemTypes = new Set([
  "function_item",
  "function_signature_item",
  "struct_item",
  "enum_item",
  "union_item",
  "trait_item",
  "impl_item",
  "type_item",
  "const_item",
  "static_item",
  "mod_item",
  "associated_type",
]);

export type LocalReferences = ReturnType<typeof createLocalReferences>;

export function createLocalReferences(
  attributes: AttributeAnalysis,
  bindings: Bindings,
  macroAround: (at: Node, fn: Node) => boolean,
) {
  const { attributesOn, conditionsOn } = attributes;
  /**
   * C-10: a reference whose head is a plain local binding or parameter of
   * the enclosing function. The reference targets that function, with the
   * binding's name and declaration span. A binding that a macro, an
   * unknown block item or a cfg alternative could introduce is unproved.
   */
  function localData(
    fn: Node | null,
    owner: string,
    at: Node,
    raw: string,
  ): Record<string, Json> {
    if (!fn || owner !== `item:${fn.startIndex}`) return {};
    // Only references in the body; a signature cannot use its parameters.
    const body = field(fn, "body");
    if (!body || at.startIndex < body.startIndex) return {};
    // Nor a closure's own parameter list (its types are not in scope).
    for (let a: Node | null = at.parent; a && a.id !== fn.id; a = a.parent)
      if (a.type === "closure_parameters") return {};
    const name = compact(raw);
    if (name === "self") {
      const p = field(fn, "parameters")?.namedChildren.find(
        (c) =>
          c.type === "self_parameter" || field(c, "pattern")?.type === "self",
      );
      const token =
        p?.type === "self_parameter"
          ? p.namedChildren.find((c) => c.type === "self")
          : p && field(p, "pattern");
      return token && !conditionsOn(p!).length
        ? { localBinding: { name, ...span(token) } }
        : {};
    }
    const b = bindings(fn, at, name),
      x = b.binding;
    if (!x?.node || x.macro || b.invalidated || b.conditional.has(name))
      return {};
    // A block item or import of the same name could make the pattern a
    // path; the resolver checks only module-level items.
    for (let a: Node | null = at.parent; a && a.id !== fn.id; a = a.parent)
      if (
        a.type === "block" &&
        a.namedChildren.some(
          (c) =>
            c.type === "use_declaration" ||
            (["const_item", "static_item", "struct_item", "enum_item"].includes(
              c.type,
            ) &&
              compact(field(c, "name")?.text ?? "") === name),
        )
      )
        return {};
    // The conservative binding facts differ only under a macro statement.
    const old = macroAround(at, fn) ? bindings(fn, at, name, true) : b;
    const fresh = freshBinding(fn, x.node, name);
    // A `mut`, `ref` or `@` binding cannot become a path pattern, so an
    // item a macro writes matters only in a block between the binding and
    // the reference; a macro whose input names it may still rebind it.
    const stable =
      old.binding?.node?.id === x.node.id &&
      !old.conditional.has(name) &&
      (fresh ? !old.invalidatedInside : !old.invalidated);
    return {
      localBinding: {
        name,
        ...span(x.node),
        ...(fresh ? { fresh: true } : {}),
      },
      ...(stable ? {} : { stdFallbackLocalUnknown: true }),
    };
  }
  /**
   * A `mut`, `ref` or `x @ …` binding is always a new binding: rustc rejects
   * one that names a constant, static or unit struct or variant (E0530), so
   * no item, written or macro-generated, can turn it into a path pattern.
   * A plain binding is new too when the name already means such a local
   * where it is written: rustc looks the name up there first, and a local
   * may be shadowed (no item scope of a block or macro may lie between).
   */
  function freshBinding(fn: Node, id: Node, name: string, depth = 0): boolean {
    const p = id.parent;
    if (!p) return false;
    if (p.type === "mut_pattern" || p.type === "ref_pattern") return true;
    if (p.type === "captured_pattern" && p.namedChildren[0]?.id === id.id)
      return true;
    const own =
      p.type === "field_pattern"
        ? !field(p, "pattern") && field(p, "name")?.id === id.id
        : ["let_declaration", "parameter"].includes(p.type) &&
          field(p, "pattern")?.id === id.id;
    if (
      own &&
      p.children.some((c) => c.type === "mutable_specifier" || c.type === "ref")
    )
      return true;
    if (depth > 16) return false;
    const earlier = bindings(fn, id, name, true);
    const e = earlier.binding;
    return (
      !!e?.node &&
      e.node.id !== id.id &&
      e.node.startIndex < id.startIndex &&
      !e.macro &&
      !earlier.invalidated &&
      !earlier.conditional.has(name) &&
      freshBinding(fn, e.node, name, depth + 1)
    );
  }
  /**
   * C-10: a bare type or const parameter name declared by an enclosing
   * generic item that is a graph symbol. Outer generics are not visible
   * inside a nested non-associated item; a block that declares a type of
   * the same name, imports or expands a statement macro is not proved.
   */
  function typeParameterData(
    n: Node,
    raw: string,
    namespace: "type" | "value",
  ): Record<string, Json> {
    const name = compact(raw);
    if (!name || name.includes("::") || name === "Self") return {};
    for (let a: Node | null = n.parent; a; a = a.parent) {
      if (
        a.type === "block" &&
        a.namedChildren.some(
          (c) =>
            c.type === "use_declaration" ||
            c.type === "macro_invocation" ||
            c.type === "macro_definition" ||
            (c.type === "expression_statement" &&
              c.namedChildren.some((x) => x.type === "macro_invocation")) ||
            ([
              "struct_item",
              "enum_item",
              "union_item",
              "type_item",
              "trait_item",
              // Value items shadow a const parameter of the same name.
              "const_item",
              "static_item",
              "function_item",
            ].includes(c.type) &&
              compact(field(c, "name")?.text ?? "") === name),
        )
      )
        return {};
      const parameter = field(a, "type_parameters")?.namedChildren.find((p) => {
        const id =
          field(p, "name") ??
          field(p, "left") ??
          (p.type === "type_identifier" ? p : null);
        // A const parameter is a value, a type parameter a type; the
        // other namespace does not see it.
        return (
          !!id &&
          compact(id.text) === name &&
          (p.type === "const_parameter") === (namespace === "value")
        );
      });
      if (parameter) {
        const id =
          field(parameter, "name") ?? field(parameter, "left") ?? parameter;
        return kinds[a.type] &&
          (a.type === "impl_item" || field(a, "name")) &&
          !attributesOn(parameter).length &&
          !parameter.namedChildren.some((c) => c.type === "attribute_item")
          ? {
              typeParameter: { name, ...span(id) },
              typeParameterOwner: `item:${a.startIndex}`,
              typeParameterNamespace: namespace,
            }
          : {};
      }
      if (
        itemTypes.has(a.type) &&
        !(
          a.parent?.type === "declaration_list" &&
          ["impl_item", "trait_item"].includes(a.parent.parent?.type ?? "")
        )
      )
        return {};
    }
    return {};
  }
  return { localData, typeParameterData };
}
