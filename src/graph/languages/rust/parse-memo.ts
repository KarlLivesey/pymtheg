// SPDX-License-Identifier: MIT
// Syntax facts that many references ask for, memoised per parse by node id.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import { compact, field } from "./parse-syntax.js";

export type SyntaxMemo = ReturnType<typeof createSyntaxMemo>;

export function createSyntaxMemo() {
  const argumentSyntaxCache = new Map<number, string>();
  function argumentSyntax(type: Node | null): string {
    if (!type) return "[]";
    const cached = argumentSyntaxCache.get(type.id);
    if (cached !== undefined) return cached;
    function syntax(n: Node): unknown {
      if (
        [
          "function_type",
          "for_lifetimes",
          "higher_ranked_trait_bound",
          "macro_invocation",
          "block",
          "binary_expression",
          "call_expression",
          "string_literal",
          "raw_string_literal",
        ].includes(n.type)
      )
        return null;
      if (
        n.type === "char_literal" ||
        n.type === "integer_literal" ||
        n.type === "boolean_literal"
      )
        return [n.type, n.text];
      const children = (
        n.type === "type_arguments" ? n.namedChildren : n.children
      ).filter((c) => c.type !== "lifetime" && !c.type.endsWith("comment"));
      if (n.type === "type_arguments" && !children.length) return [n.type, []];
      if (!children.length)
        return [
          n.type,
          ["identifier", "type_identifier"].includes(n.type)
            ? compact(n.text)
            : n.text,
        ];
      const values = children.map(syntax);
      return values.some((v) => v === null) ? null : [n.type, values];
    }
    const args = field(type, "type_arguments");
    const nodes =
      args?.namedChildren.filter(
        (c) => c.type !== "lifetime" && !c.type.endsWith("comment"),
      ) ?? [];
    const shapes = nodes.map(syntax),
      value = shapes.some((v) => v === null) ? "" : JSON.stringify(shapes);
    argumentSyntaxCache.set(type.id, value);
    return value;
  }
  // The generic parameters, lifetimes included, in scope at each node asked
  // about and at its ancestors: a node without its own shares its parent's.
  const genericNamesCache = new Map<number, ReadonlySet<string>>();
  function genericNames(n: Node): ReadonlySet<string> {
    const waiting: Node[] = [];
    let names: ReadonlySet<string> | undefined;
    for (let at: Node | null = n; at && !names; at = parentOf(at)) {
      names = genericNamesCache.get(at.id);
      if (!names) waiting.push(at);
    }
    names ??= new Set();
    for (const at of waiting.reverse()) {
      const own = field(at, "type_parameters")?.namedChildren;
      if (own?.length)
        names = new Set([
          ...names,
          ...own.map((p) => compact(field(p, "name")?.text ?? p.text)),
        ]);
      genericNamesCache.set(at.id, names);
    }
    return names;
  }
  /** Whether a generic parameter in scope at `n` has the name `name`. */
  const genericShadow = (n: Node, name: string): boolean =>
    genericNames(n).has(compact(name));
  const genericBindingsCache = new Map<number, string>();
  function genericBindings(n: Node): string {
    const cached = genericBindingsCache.get(n.id);
    if (cached !== undefined) return cached;
    const names = new Set<string>();
    let parent: Node | null = n;
    while (parent && parent.type !== "mod_item") {
      for (const parameter of field(parent, "type_parameters")?.namedChildren ??
        []) {
        const name = compact(field(parameter, "name")?.text ?? parameter.text);
        if (!name.startsWith("'")) names.add(name);
      }
      parent = parentOf(parent);
    }
    const value = [...names].join(",");
    genericBindingsCache.set(n.id, value);
    return value;
  }
  // C-10: whether a macro statement sits in a block around `at`; only
  // then can the conservative binding facts differ from the others.
  const macroBlocks = new Map<number, boolean>();
  function macroAround(at: Node, fn: Node): boolean {
    for (let a: Node | null = parentOf(at); a; a = parentOf(a)) {
      if (a.type === "block") {
        let found = macroBlocks.get(a.id);
        if (found === undefined) {
          found = a.namedChildren.some(
            (c) =>
              c.type === "macro_invocation" ||
              (c.type === "expression_statement" &&
                c.namedChildren.some((x) => x.type === "macro_invocation")),
          );
          macroBlocks.set(a.id, found);
        }
        if (found) return true;
      }
      if (a.id === fn.id) break;
    }
    return false;
  }
  return { argumentSyntax, genericBindings, genericShadow, macroAround };
}
