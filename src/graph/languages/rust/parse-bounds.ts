// SPDX-License-Identifier: MIT
/** Written trait bounds: of a type parameter, and a trait's supertraits. */
import type { Node } from "web-tree-sitter";
import { parentOf } from "./parse-parents.js";
import { compact, field } from "./parse-syntax.js";

/** The trait paths written in one `trait_bounds` list; `?Sized` and lifetimes are not traits. */
export function boundPaths(bounds: Node | null): string[] {
  const paths: Node[] = [];
  for (const b of bounds?.namedChildren ?? []) {
    const t = b.type === "higher_ranked_trait_bound" ? field(b, "type") : b;
    if (
      t &&
      ["type_identifier", "scoped_type_identifier", "generic_type"].includes(
        t.type,
      )
    )
      paths.push(t);
  }
  return paths.map((t) => t.text.replace(/\br#/g, "").trim());
}

/**
 * The bounds on the type parameter `name` that declares the receiver's type:
 * inline on its declaration and in `where` clauses of every item from the
 * call out to that declaration. Each bound keeps the lexical scope it is
 * written in. Undefined when `name` is not a type parameter in scope.
 */
export function parameterBounds(
  at: Node,
  name: string,
  scopeOf: (n: Node) => string | undefined,
): string[][] | undefined {
  const bounds: string[][] = [];
  const add = (list: Node | null) => {
    const scope = list ? scopeOf(list) : undefined;
    if (list && scope !== undefined)
      for (const path of boundPaths(list)) bounds.push([path, scope]);
  };
  for (let item: Node | null = at; item; item = parentOf(item)) {
    for (const where of item.namedChildren.filter(
      (c) => c.type === "where_clause",
    ))
      for (const p of where.namedChildren) {
        const left = field(p, "left");
        const subject =
          left?.type === "higher_ranked_trait_bound"
            ? field(left, "type")
            : left;
        if (subject && compact(subject.text) === name) add(field(p, "bounds"));
      }
    const declared = field(item, "type_parameters")?.namedChildren.find(
      (p) => compact(field(p, "name")?.text ?? "") === name,
    );
    if (declared) {
      add(field(declared, "bounds"));
      return bounds;
    }
  }
  return undefined;
}
