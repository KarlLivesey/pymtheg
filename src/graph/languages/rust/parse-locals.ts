// SPDX-License-Identifier: MIT
// C-10 local references: a name that means a binding of the enclosing
// function, or a generic parameter of an enclosing item.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import { LOCAL_CALLS } from "../../link-kinds.js";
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
  const { attributesOn } = attributes;
  /**
   * C-10: a reference whose head is a plain local binding or parameter of
   * the enclosing function. The reference targets that function, with the
   * binding's name and declaration span. A binding that a macro, an
   * unknown block item or a cfg alternative could introduce is unproved.
   */
  function bindingOf(
    fn: Node | null,
    owner: string,
    at: Node,
    raw: string,
  ): { node: Node; data: Record<string, Json> } | undefined {
    if (!fn || owner !== `item:${fn.startIndex}`) return undefined;
    // Only references in the body; a signature cannot use its parameters.
    const body = field(fn, "body");
    if (!body || at.startIndex < body.startIndex) return undefined;
    // Nor a closure's own parameter list (its types are not in scope).
    for (
      let a: Node | null = parentOf(at);
      a && a.id !== fn.id;
      a = parentOf(a)
    )
      if (a.type === "closure_parameters") return undefined;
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
      // What the function stands under holds for its uses too.
      return token && !attributesOn(p!).length
        ? { node: token, data: { localBinding: { name, ...span(token) } } }
        : undefined;
    }
    const b = bindings(fn, at, name, false, true),
      x = b.binding;
    if (!x?.node || x.macro || b.invalidated || b.conditional.has(name))
      return undefined;
    // A block item of the same name could make the pattern a path. A block
    // import could too: the resolver then looks the name up where it is
    // used, which sees every import the pattern sees.
    let blockImports = false;
    for (
      let a: Node | null = parentOf(at);
      a && a.id !== fn.id;
      a = parentOf(a)
    )
      if (a.type === "block")
        for (const c of a.namedChildren)
          if (c.type === "use_declaration") blockImports = true;
          else if (
            ["const_item", "static_item", "struct_item", "enum_item"].includes(
              c.type,
            ) &&
            compact(field(c, "name")?.text ?? "") === name
          )
            return undefined;
    // The conservative binding facts differ only under a macro statement.
    const old = macroAround(at, fn) ? bindings(fn, at, name, true, true) : b;
    const fresh = freshBinding(fn, x.node, name);
    // A `mut`, `ref` or `@` binding cannot become a path pattern, so an
    // item a macro writes matters only in a block between the binding and
    // the reference; a macro whose input names it may still rebind it.
    const stable =
      old.binding?.node?.id === x.node.id &&
      !old.conditional.has(name) &&
      (fresh ? !old.invalidatedInside : !old.invalidated);
    const data = {
      localBinding: {
        name,
        ...span(x.node),
        ...(fresh
          ? { fresh: true }
          : typedBinding(x.node, fn)
            ? { typed: true }
            : blockImports
              ? { blockImports: true }
              : {}),
      },
      ...(stable ? {} : { stdFallbackLocalUnknown: true }),
    };
    return { node: x.node, data };
  }
  const localData = (
    ...at: Parameters<typeof bindingOf>
  ): Record<string, Json> => bindingOf(...at)?.data ?? {};
  /**
   * What a call of a bare name is: of an item, or through a local or a
   * parameter of the function. The latter calls no function that is known.
   */
  function called(...at: Parameters<typeof bindingOf>): {
    kind: string;
    data: Record<string, Json>;
  } {
    const binding = bindingOf(...at);
    if (!binding) return { kind: "calls", data: {} };
    let list: Node | null = binding.node;
    while (list && !/^(block|let_declaration|.*parameters)$/.test(list.type))
      list = parentOf(list);
    const through = list?.type.endsWith("parameters") ? "parameter" : "local";
    return { kind: LOCAL_CALLS, data: { ...binding.data, through } };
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
    const p = parentOf(id);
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
   * A parameter or `let` that is the whole pattern, with a type no
   * irrefutable path pattern can have, is a new binding whatever a macro
   * emits (`typed`; a written item of its name still withholds it). A path
   * pattern there must name a unit struct or variant of exactly that type, or
   * a constant of it with a single value (any other constant is a refutable
   * pattern, E0005). These types are none of those, whatever a macro adds:
   * a primitive other than `()` (str and numbers have many values); `&mut T`
   * (no constant holds one, E0764); a slice, or a reference to one of
   * these; `impl Trait`; a type parameter of an enclosing item (no item
   * has it as its type); a non-empty tuple of these.
   */
  function typedBinding(id: Node, fn: Node): boolean {
    const p = parentOf(id);
    if (
      !p ||
      !["let_declaration", "parameter"].includes(p.type) ||
      field(p, "pattern")?.id !== id.id
    )
      return false;
    const type = field(p, "type");
    if (type) return manyValued(type, fn);
    // Each closure expression has its own anonymous type. No constant,
    // unit struct or variant can name that value in a pattern. A closure
    // coerced to a function pointer by an annotation is not covered here.
    return (
      p.type === "let_declaration" &&
      !field(p, "alternative") &&
      field(p, "value")?.type === "closure_expression"
    );
  }
  function manyValued(type: Node, fn: Node): boolean {
    switch (type.type) {
      case "primitive_type":
        return type.text !== "!";
      case "reference_type":
        return (
          type.children.some((c) => c.type === "mutable_specifier") ||
          (!!field(type, "type") && manyValued(field(type, "type")!, fn))
        );
      case "array_type":
        // `[T]`, a slice: lengths differ.
        return !field(type, "length");
      case "abstract_type":
        return true;
      case "tuple_type":
        return (
          type.namedChildren.length > 0 &&
          type.namedChildren.every((c) => manyValued(c, fn))
        );
      case "type_identifier":
        return genericOf(fn, type.text);
      default:
        return false;
    }
  }
  /** Whether `name` is a type parameter of `fn` or an enclosing impl or trait. */
  function genericOf(fn: Node, name: string): boolean {
    // The function's own parameters, then those of the impl or trait it is
    // directly declared in; an outer function's are not visible (E0401).
    const owner =
      parentOf(fn)?.type === "declaration_list" ? parentOf(parentOf(fn)) : null;
    for (const a of [fn, owner]) {
      if (
        !a ||
        (a.id !== fn.id && !["impl_item", "trait_item"].includes(a.type))
      )
        continue;
      const found = field(a, "type_parameters")?.namedChildren.some((p) => {
        const id =
          field(p, "name") ??
          field(p, "left") ??
          (p.type === "type_identifier" ? p : null);
        return (
          !!id && p.type !== "const_parameter" && compact(id.text) === name
        );
      });
      if (found) return true;
    }
    return false;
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
    for (let a: Node | null = parentOf(n); a; a = parentOf(a)) {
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
          parentOf(a)?.type === "declaration_list" &&
          ["impl_item", "trait_item"].includes(
            parentOf(parentOf(a))?.type ?? "",
          )
        )
      )
        return {};
    }
    return {};
  }
  return { localData, called, typeParameterData };
}
