// SPDX-License-Identifier: MIT
/** Written trait bounds: of a type parameter, and a trait's supertraits. */
import type { SyntaxNode as Node } from "../../syntax-tree.js";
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
 * An impl's predicates on its own type parameters: `[parameter, trait path]`
 * pairs and the parameters relaxed by `?Sized` (every other one must be
 * `Sized`). Outlives bounds are dropped: they never decide method selection.
 * Undefined when any predicate is another shape (a bound on another type, a
 * higher-ranked or lifetime-carrying trait, a trait naming a parameter), so a
 * caller never compares predicates it cannot read.
 */
export function implPredicates(
  impl: Node,
): { bounds: string[][]; unsized: string[] } | undefined {
  const params = (field(impl, "type_parameters")?.namedChildren ?? [])
    .filter((p) => p.type === "type_parameter")
    .map((p) => compact(field(p, "name")?.text ?? ""));
  const mentions = new RegExp(
    `\\b(?:${params.map((p) => p.replace(/\W/g, "")).join("|") || "$^"})\\b`,
  );
  const bounds: string[][] = [],
    unsized: string[] = [];
  const add = (name: string, list: Node | null): boolean => {
    for (const b of list?.namedChildren ?? []) {
      if (b.type === "lifetime") continue;
      if (b.type === "removed_trait_bound") {
        if (compact(b.text) !== "?Sized") return false;
        unsized.push(name);
      } else if (
        ["type_identifier", "scoped_type_identifier", "generic_type"].includes(
          b.type,
        ) &&
        !b.text.includes("'") &&
        !mentions.test(b.text)
      )
        bounds.push([name, compact(b.text.replace(/\br#/g, ""))]);
      else return false;
    }
    return true;
  };
  for (const p of field(impl, "type_parameters")?.namedChildren ?? [])
    if (
      p.type === "type_parameter" &&
      !add(compact(field(p, "name")?.text ?? ""), field(p, "bounds"))
    )
      return undefined;
  for (const where of impl.namedChildren.filter(
    (c) => c.type === "where_clause",
  ))
    for (const p of where.namedChildren) {
      const left = field(p, "left");
      if (left?.type === "lifetime") continue;
      if (
        left?.type !== "type_identifier" ||
        !params.includes(compact(left.text)) ||
        !add(compact(left.text), field(p, "bounds"))
      )
        return undefined;
    }
  return { bounds, unsized };
}

/**
 * The bounds on the type parameter `name` that declares the receiver's type:
 * inline on its declaration and in `where` clauses of every item from the
 * call out to that declaration. Each bound keeps the lexical scope it is
 * written in. Undefined when `name` is not a type parameter in scope.
 * `relaxed.unsized` is set when a `?Sized` bound relaxes it.
 */
export function parameterBounds(
  at: Node,
  name: string,
  scopeOf: (n: Node) => string | undefined,
  relaxed?: { unsized: boolean },
): string[][] | undefined {
  const bounds: string[][] = [];
  const add = (list: Node | null) => {
    const scope = list ? scopeOf(list) : undefined;
    if (list && scope !== undefined)
      for (const path of boundPaths(list)) bounds.push([path, scope]);
    if (list?.namedChildren.some((b) => b.type === "removed_trait_bound"))
      if (relaxed) relaxed.unsized = true;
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
