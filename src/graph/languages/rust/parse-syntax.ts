// SPDX-License-Identifier: MIT
// Syntax queries over one Rust tree that need no per-parse state.
import type { SyntaxNode as Node } from "./syntax-tree.js";
import { parentOf } from "./parse-parents.js";

import { field } from "./syntax-tree.js";
export { field };
export const span = (n: Node) => ({ start: n.startIndex, end: n.endIndex });
export const compact = (s: string) =>
  s.replace(/\s+/g, "").replace(/\br#/g, "");
export const kinds: Record<string, string> = {
  mod_item: "module",
  function_item: "function",
  function_signature_item: "function",
  struct_item: "struct",
  enum_item: "enum",
  enum_variant: "variant",
  trait_item: "trait",
  type_item: "type",
  associated_type: "type",
  const_item: "const",
  static_item: "static",
  macro_definition: "macro",
  impl_item: "impl",
};

/** Classify references by their syntax, never by an enclosing guard's pattern. */
export function referencePosition(n: Node):
  | {
      namespace: "type" | "value" | "macro";
      pattern?: boolean;
      constructorHead?: "literal" | "pattern";
    }
  | undefined {
  let head = n;
  while (
    parentOf(head) &&
    ["generic_type", "generic_type_with_turbofish"].includes(
      parentOf(head)!.type,
    ) &&
    field(parentOf(head)!, "type")?.id === head.id
  )
    head = parentOf(head)!;
  const parent = parentOf(head);
  if (!parent) return undefined;
  if (
    parent.type === "macro_invocation" &&
    field(parent, "macro")?.id === head.id
  )
    return { namespace: "macro" };
  if (
    parent.type === "struct_expression" &&
    field(parent, "name")?.id === head.id
  )
    return { namespace: "type", constructorHead: "literal" };
  if (parent.type === "struct_pattern" && field(parent, "type")?.id === head.id)
    return { namespace: "type", constructorHead: "pattern", pattern: true };
  if (
    parent.type === "tuple_struct_pattern" &&
    field(parent, "type")?.id === head.id
  )
    return { namespace: "value", pattern: true };
  // A type nested in a pattern (e.g. a constructor's generic argument) is
  // still a type. Cast types inside a match guard take this same route.
  if (
    [
      "type_identifier",
      "scoped_type_identifier",
      "generic_type",
      "generic_type_with_turbofish",
    ].includes(head.type)
  )
    return { namespace: "type" };
  if (
    [
      "identifier",
      "scoped_identifier",
      "self",
      "field_expression",
      "generic_function",
    ].includes(n.type)
  ) {
    let child = head;
    let ancestor: Node | null = parent;
    while (ancestor) {
      // Tree-sitter nests the guard in match_pattern.condition. Stop BEFORE
      // treating that wrapper as a pattern; nested let-patterns still count.
      if (
        ancestor.type === "match_pattern" &&
        field(ancestor, "condition")?.id === child.id
      )
        break;
      if (ancestor.type.endsWith("_pattern"))
        return { namespace: "value", pattern: true };
      if (
        [
          "parameter",
          "let_declaration",
          "let_condition",
          "match_arm",
          "function_item",
          "call_expression",
          "block",
        ].includes(ancestor.type)
      )
        break;
      child = ancestor;
      ancestor = parentOf(ancestor);
    }
    if (
      [
        "arguments",
        "block",
        "expression_statement",
        "return_expression",
        "array_expression",
        "tuple_expression",
        "binary_expression",
        "reference_expression",
        "assignment_expression",
        "match_arm",
        "field_initializer",
        "struct_expression",
        "let_declaration",
        "if_expression",
        "match_expression",
        "call_expression",
        "generic_function",
        "field_expression",
        "type_cast_expression",
        "match_pattern",
        "let_condition",
        "parenthesized_expression",
      ].includes(parent.type)
    )
      return { namespace: "value" };
  }
  return undefined;
}
// Every statement-level invocation is a candidate: the non-conservative
// binding pass treats it as scope-neutral, the conservative pass does
// not, and the resolver applies the conservative facts (stdFallback*)
// and opacity unless it proves the macro neutral where it is invoked:
// a standard statement macro, an audited ecosystem macro, or a readable
// workspace `macro_rules!` macro whose arms emit no item or `let` (R1-K).
export const neutralMacro = (n: Node): boolean => n.type === "macro_invocation";
// Macro expansion can shadow bare names only in a lexical item container.
// Fields/variants and associated items do not introduce lexical bindings.
export const lexicalItemContainer = (n: Node | null): boolean =>
  !!n &&
  (["source_file", "block"].includes(n.type) ||
    (n.type === "declaration_list" &&
      !["impl_item", "trait_item"].includes(parentOf(n)?.type ?? "")));

/** Parenthesized/bracketed final macros are expressions; braces can still emit items. */
export function tailMacro(n: Node): boolean {
  return (
    n.type === "macro_invocation" &&
    !n.namedChildren.some(
      (c) => c.type === "token_tree" && c.text.startsWith("{"),
    ) &&
    parentOf(n)?.type === "block" &&
    parentOf(n)!
      .children.filter(
        (c) => c.startIndex >= n.endIndex && !c.type.endsWith("comment"),
      )
      .every((c) => c.type === "}")
  );
}
export function libraryNamePath(n: Node | null): string {
  if (!n) return "";
  if (n.type === "generic_type") return libraryNamePath(field(n, "type"));
  if (n.type === "scoped_identifier" || n.type === "scoped_type_identifier") {
    const path = field(n, "path"),
      prefix = libraryNamePath(path);
    if (path && !prefix) return "";
    return prefix + "::" + compact(field(n, "name")?.text ?? "");
  }
  return /^[\p{ID_Start}_][\p{ID_Continue}_]*$/u.test(compact(n.text))
    ? compact(n.text)
    : "";
}
export function genericShadow(n: Node, name: string): boolean {
  let parent: Node | null = n;
  while (parent) {
    const parameters = field(parent, "type_parameters");
    if (
      parameters?.namedChildren.some(
        (p) => compact(field(p, "name")?.text ?? p.text) === compact(name),
      )
    )
      return true;
    parent = parentOf(parent);
  }
  return false;
}
export function arity(list: Node | null) {
  let minimum = 0,
    maximum = 0,
    optional = false;
  for (const child of list?.namedChildren ?? []) {
    if (child.type.endsWith("comment")) continue;
    // A trailing C variadic accepts zero or more additional arguments.
    if (child.type === "variadic_parameter")
      return { minimum, maximum: Number.MAX_SAFE_INTEGER };
    if (child.type === "attribute_item") {
      optional ||= /\bcfg(?:_attr)?\b/.test(child.text);
      continue;
    }
    maximum++;
    if (!optional) minimum++;
    optional = false;
  }
  return { minimum, maximum };
}
// Receiver grammar, including typed self, is inspected structurally. Raw
// source is retained separately; lifetimes never hide a mutable_specifier.
export function receiverInfo(fn: Node | null) {
  const parameter =
    fn &&
    field(fn, "parameters")?.namedChildren.find(
      (c) =>
        c.type === "self_parameter" || field(c, "pattern")?.type === "self",
    );
  if (!parameter)
    return {
      kind: "none",
      borrow: "unknown",
      mutable: false,
      syntax: "",
      type: "",
    };
  const type = field(parameter, "type");
  const mutable = parameter.namedChildren.some(
    (c) => c.type === "mutable_specifier",
  );
  const reference =
    (type?.type === "reference_type" && field(type, "type")?.text === "Self") ||
    (!type && parameter.children.some((c) => c.type === "&"));
  const referenceMutable =
    reference &&
    (type ?? parameter).namedChildren.some(
      (c) => c.type === "mutable_specifier",
    );
  const owned =
    !type || (type.type === "type_identifier" && type.text === "Self");
  const borrow = reference
    ? referenceMutable
      ? "mutable"
      : "shared"
    : owned
      ? "owned"
      : "unknown";
  return {
    kind:
      borrow === "mutable"
        ? "&mut self"
        : borrow === "shared"
          ? "&self"
          : borrow === "owned"
            ? "self"
            : "unknown",
    borrow,
    mutable,
    syntax: parameter.text,
    type: type?.text ?? "Self",
  };
}
export function patternNames(n: Node): Node[] {
  // C-21: closure parameters may carry outer attributes
  // (`|#[allow(unused)] x|`); an attribute's tokens bind nothing.
  if (n.type === "attribute_item") return [];
  if (["identifier", "shorthand_field_identifier", "self"].includes(n.type))
    return n.text === "_" ? [] : [n];
  if (
    [
      "scoped_identifier",
      "scoped_type_identifier",
      "type_identifier",
      "field_identifier",
    ].includes(n.type)
  )
    return [];
  if (n.type === "field_pattern") {
    const value = field(n, "pattern") ?? field(n, "name");
    return value ? patternNames(value) : [];
  }
  return n.namedChildren
    .filter(
      (c) =>
        field(n, "type")?.id !== c.id && field(n, "condition")?.id !== c.id,
    )
    .flatMap(patternNames);
}
/** Each leaf of a use tree with its full path and the name it binds. */
export function useTree(
  n: Node,
  prefix: string,
  leaf: (n: Node, name: string, alias: string) => void,
): void {
  if (n.type === "scoped_use_list") {
    const p = field(n, "path")?.text;
    useTree(field(n, "list")!, prefix + (p ? compact(p) + "::" : ""), leaf);
  } else if (n.type === "use_list") {
    for (const c of n.namedChildren) useTree(c, prefix, leaf);
  } else {
    const rename = n.type === "use_as_clause";
    let name = prefix + compact(rename ? field(n, "path")!.text : n.text);
    if (name.endsWith("::self")) name = name.slice(0, -6);
    const alias = rename ? field(n, "alias")!.text : name.split("::").at(-1)!;
    leaf(n, name, alias);
  }
}
/** The names a use tree binds, `*` for a glob, appended to `names`. */
export function useNames(n: Node, names: string[]): void {
  useTree(n, "", (leaf, _name, alias) => {
    names.push(leaf.type === "use_wildcard" ? "*" : compact(alias));
  });
}
