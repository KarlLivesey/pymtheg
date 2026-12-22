// SPDX-License-Identifier: MIT
// C-10 receiver recipes for locals bound by patterns, `for` loops and
// closure parameters: the bound value's recipe (the scrutinee, the iterated
// expression, or the call the closure is passed to) and the destructuring
// steps from it to the binding, for the resolver to follow with Rust's
// binding modes.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import type { Json } from "../../types.js";
import type { Binding } from "./parse-bindings.js";
import { arity, compact, field } from "./parse-syntax.js";

type Recipe = Record<string, Json>;
const gap = (w: string): Recipe => ({ k: "?", w });
const isComment = (n: Node) => n.type.endsWith("comment");

/** The steps from a pattern's root to the binding, root first, or a gap. */
function steps(
  x: Binding,
  scope: string,
): { steps: Recipe[]; ref?: string; mut?: true } | string {
  const out: Recipe[] = [];
  let ref: string | undefined;
  let mut = false;
  let field_: string | undefined;
  let cur = x.node!;
  const own = (n: Node) => {
    if (n.children.some((c) => c.type === "ref"))
      ref = n.namedChildren.some((c) => c.type === "mutable_specifier")
        ? "mutable"
        : "shared";
    else if (n.namedChildren.some((c) => c.type === "mutable_specifier"))
      mut = true;
  };
  while (cur.id !== x.pattern.id) {
    const p = parentOf(cur);
    if (!p) return "pattern-shape";
    switch (p.type) {
      case "ref_pattern":
      case "mut_pattern":
        if (out.length || field_) return "pattern-shape";
        own(p);
        break;
      case "captured_pattern":
      case "match_pattern":
      case "parenthesized_pattern":
        break;
      case "field_pattern": {
        if (out.length) return "pattern-shape";
        if (field(p, "pattern")?.id !== cur.id) own(p);
        const name = field(p, "name");
        if (!name) return "pattern-shape";
        field_ = compact(name.text);
        break;
      }
      case "struct_pattern": {
        const type = field(p, "type");
        if (!field_ || !type) return "pattern-shape";
        out.push({ k: "sf", p: compact(type.text), s: scope, n: field_ });
        field_ = undefined;
        break;
      }
      case "tuple_struct_pattern":
      case "tuple_pattern": {
        const type = field(p, "type");
        const items = p.namedChildren.filter(
          (c) => c.id !== type?.id && !isComment(c),
        );
        const i = items.findIndex((c) => c.id === cur.id);
        if (
          i < 0 ||
          items
            .slice(0, i + 1)
            .some((c) => c.type === "remaining_field_pattern")
        )
          return "pattern-shape";
        out.push(
          type
            ? { k: "tv", p: compact(type.text), s: scope, i }
            : { k: "tt", i },
        );
        break;
      }
      case "reference_pattern":
        out.push({
          k: "d",
          ...(p.namedChildren.some((c) => c.type === "mutable_specifier")
            ? { m: true }
            : {}),
        });
        break;
      default:
        return "pattern-shape";
    }
    cur = p;
  }
  if (field_) return "pattern-shape";
  return {
    steps: out.reverse(),
    ...(ref ? { ref } : {}),
    ...(mut ? { mut: true as const } : {}),
  };
}

/**
 * The recipe of a local bound by a pattern, a `for` loop or a closure
 * parameter. `value` builds the recipe of an expression; `typed` one of a
 * written type.
 */
export function bindingRecipe(
  x: Binding,
  scope: string,
  value: (n: Node) => Recipe,
  typed: (type: Node) => Recipe,
): Recipe {
  const root = x.pattern;
  const owner = parentOf(root);
  if (!owner) return gap("pattern-binding");
  let source: Recipe;
  if (owner.type === "let_declaration" || owner.type === "let_condition") {
    const v = field(owner, "value");
    if (!v) return gap("uninitialized");
    source = value(v);
  } else if (owner.type === "match_arm") {
    const match = parentOf(parentOf(owner));
    const v = match?.type === "match_expression" && field(match, "value");
    if (!v) return gap("pattern-binding");
    source = value(v);
  } else if (owner.type === "for_expression") {
    const v = field(owner, "value");
    if (!v) return gap("iterator-item");
    const inner = value(v);
    source = inner.k === "?" ? inner : { k: "item", e: inner };
  } else if (
    owner.type === "closure_parameters" ||
    (owner.type === "parameter" &&
      parentOf(owner)?.type === "closure_parameters")
  )
    source = closureSource(owner, root, value, typed);
  else if (owner.type === "parameter") {
    const type = field(owner, "type");
    source = type ? typed(type) : gap("parameter-shape");
  } else return gap("pattern-binding");
  if (source.k === "?") return source;
  const path = steps(x, scope);
  if (typeof path === "string") return gap(path);
  return { k: "pat", e: source, st: path.steps, ...pick(path) };
}

const pick = (p: { ref?: string; mut?: true }): Recipe => ({
  ...(p.ref ? { r: p.ref } : {}),
  ...(p.mut ? { mb: true } : {}),
});

/**
 * A closure parameter's value: a written type, or the closure's place among
 * a method call's arguments, whose `Fn` bound types it.
 */
function closureSource(
  owner: Node,
  root: Node,
  value: (n: Node) => Recipe,
  typed: (type: Node) => Recipe,
): Recipe {
  const parameter = owner.type === "parameter" ? owner : null;
  const params = parameter ? parentOf(parameter)! : owner;
  const written = parameter && field(parameter, "type");
  if (written) return typed(written);
  const closure = parentOf(params);
  if (closure?.type !== "closure_expression") return gap("closure-parameter");
  const list = params.namedChildren.filter((c) => !isComment(c));
  const index = list.findIndex((c) => c.id === (parameter ?? root).id);
  const args = parentOf(closure);
  const call = parentOf(args);
  if (
    index < 0 ||
    args?.type !== "arguments" ||
    call?.type !== "call_expression"
  )
    return gap("closure-parameter");
  const f = field(call, "function");
  if (f?.type !== "field_expression") return gap("closure-parameter");
  const receiver = field(f, "value");
  const method = field(f, "field");
  if (!receiver || !method) return gap("closure-parameter");
  const inner = value(receiver);
  if (inner.k === "?") return inner;
  const counts = arity(args);
  return {
    k: "cl",
    e: inner,
    n: compact(method.text),
    c: counts.maximum,
    cm: counts.minimum,
    ai: args.namedChildren
      .filter((c) => !isComment(c))
      .findIndex((c) => c.id === closure.id),
    pi: index,
  };
}
