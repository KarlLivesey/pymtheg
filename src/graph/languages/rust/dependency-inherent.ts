// SPDX-License-Identifier: MIT
// Inherent impls in a dependency module, read from syntax alone: which type
// each names, the public methods it declares and how each takes `self`.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { implPredicates } from "./parse-bounds.js";
import { compact, field, receiverInfo } from "./parse-syntax.js";

/** One `impl Type { … }` block (no trait). */
export type InherentImpl = {
  /** Public methods by name, and how each takes `self`; null when a macro in the body may add more. */
  methods: Record<string, string> | null;
  /** Names of methods not visible outside the crate. */
  hidden: string[];
  /** Each public function's written return type (empty for none) and its parameters other than `self`. */
  signatures: Record<string, { returns: string; arity: number }>;
  /** Written type arguments, each a distinct parameter of the impl. */
  parameters: number | null;
  /** The impl's parameters or a where clause carry bounds. */
  bounded: boolean;
  /** The self type's written arguments, in order. */
  args: string[];
  /**
   * Its trait bounds on its own parameters (`[parameter, path]`) and the
   * parameters relaxed by `?Sized`; null when some predicate is another shape.
   */
  predicates: { bounds: string[][]; unsized: string[] } | null;
};

/** Generic parameters an item declares (lifetimes and consts included). */
export function genericCount(item: Node): number {
  return (
    field(item, "type_parameters")?.namedChildren.filter(
      (p) => p.type !== "attribute_item",
    ).length ?? 0
  );
}

/**
 * The type an inherent impl block names, when written as a plain name in
 * its own module (`impl<T> Name<T>`), and what it declares.
 */
export function inherentImpl(
  item: Node,
): { name: string; impl: InherentImpl } | undefined {
  if (field(item, "trait")) return undefined;
  const type = field(item, "type");
  const head = type?.type === "generic_type" ? field(type, "type") : type;
  if (head?.type !== "type_identifier") return undefined;
  const params = field(item, "type_parameters")?.namedChildren ?? [];
  const names = params.map((p) => compact(field(p, "name")?.text ?? ""));
  const bounded =
    item.namedChildren.some((c) => c.type === "where_clause") ||
    params.some((p) => !!field(p, "bounds") || p.type === "metavariable");
  const args =
    type!.type === "generic_type"
      ? (field(type!, "type_arguments")?.namedChildren ?? [])
      : [];
  const written = args.map((a) => compact(a.text));
  const parameters =
    written.every((a) => names.includes(a)) &&
    new Set(written).size === written.length
      ? written.length
      : null;
  let methods: Record<string, string> | null = {};
  const hidden: string[] = [];
  const signatures: InherentImpl["signatures"] = {};
  for (const member of field(item, "body")?.namedChildren ?? []) {
    if (member.type === "macro_invocation") methods = null;
    if (member.type !== "function_item") continue;
    const name = compact(field(member, "name")?.text ?? "");
    const v = member.namedChildren.find(
      (c) => c.type === "visibility_modifier",
    );
    if (compact(v?.text ?? "") !== "pub") hidden.push(name);
    else if (methods) {
      const info = receiverInfo(member);
      methods[name] = info.kind === "none" ? "none" : info.borrow;
      const parameters = field(member, "parameters")?.namedChildren ?? [];
      signatures[name] = {
        returns: compact(field(member, "return_type")?.text ?? ""),
        arity: parameters.filter(
          (p) => p.type === "parameter" && field(p, "pattern")?.type !== "self",
        ).length,
      };
    }
  }
  return {
    name: compact(head.text),
    impl: {
      methods,
      hidden,
      signatures,
      parameters,
      bounded,
      args: written,
      predicates: bounded ? (implPredicates(item) ?? null) : null,
    },
  };
}
