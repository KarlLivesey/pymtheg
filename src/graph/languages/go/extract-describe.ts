// SPDX-License-Identifier: MIT
// Syntactic descriptions of expression values (see `Desc`).
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { type Desc, PREDECLARED_TYPES } from "./model.js";
import {
  fieldOf,
  MAX_TERM_DEPTH,
  named,
  TYPE_NODES,
  unparen,
} from "./extract-syntax.js";
import {
  type LocalScopes,
  lookupLocal,
  resultDescs,
  typedValue,
} from "./extract-types.js";

/**
 * Syntactic description of an expression's value; never consults other files.
 * Depth-bounded: `depth` counts the enclosing `describe` calls; deeper is
 * unknown.
 */
export function describe(local: LocalScopes, node: Node, depth = 0): Desc {
  if (depth >= MAX_TERM_DEPTH) return { k: "unknown" };
  return describeOf(local, node, depth + 1);
}

function describeOf(local: LocalScopes, node: Node, depth: number): Desc {
  const current = unparen(node);
  switch (current.type) {
    case "nil":
    case "true":
    case "false":
    case "iota":
    case "identifier": {
      const bound = lookupLocal(local, current.text);
      if (bound?.k === "localtype") return { k: "opaque" };
      if (bound) return bound;
      return { k: "name", n: current.text };
    }
    case "selector_expression": {
      const operand = fieldOf(current, "operand");
      const field = fieldOf(current, "field");
      if (!operand || !field) return { k: "unknown" };
      return { k: "sel", x: describe(local, operand, depth), n: field.text };
    }
    case "unary_expression": {
      const operator = current.children[0]?.text;
      const operand = fieldOf(current, "operand");
      if (!operand) return { k: "unknown" };
      if (operator === "&" || operator === "*")
        return describe(local, operand, depth);
      if (operator === "<-")
        return { k: "elem", x: describe(local, operand, depth) };
      return { k: "unknown" };
    }
    case "composite_literal":
    case "type_assertion_expression": {
      const type = fieldOf(current, "type");
      return type ? typedValue(local, type) : { k: "unknown" };
    }
    case "index_expression": {
      const operand = fieldOf(current, "operand");
      return operand
        ? { k: "elem", x: describe(local, operand, depth) }
        : { k: "unknown" };
    }
    case "slice_expression": {
      const operand = fieldOf(current, "operand");
      return operand ? describe(local, operand, depth) : { k: "unknown" };
    }
    case "func_literal":
      return {
        k: "func",
        r: resultDescs(local, fieldOf(current, "result")),
      };
    case "call_expression": {
      const fn = fieldOf(current, "function");
      if (!fn) return { k: "unknown" };
      const callee = unparen(fn);
      const args = named(fieldOf(current, "arguments"));
      if (callee.type === "identifier" && !lookupLocal(local, callee.text)) {
        // new(T), make(T, …) and append(s, …) have syntactically evident results
        // only if the builtin is what is called. A package-level declaration in
        // any file may shadow it, so resolution decides: `b` is used only when
        // the name does not resolve to a declaration.
        // Go 1.26: `new(expr)` takes a value; the grammar keeps the type
        // reading whenever the argument also reads as a type, so an
        // expression node here is always a value, and the result points at
        // that value's type.
        const hint =
          callee.text === "new" &&
          args[0] &&
          !TYPE_NODES.has(unparen(args[0]).type)
            ? describe(local, args[0], depth)
            : (callee.text === "new" || callee.text === "make") && args[0]
              ? typedValue(local, args[0])
              : callee.text === "append" && args[0]
                ? describe(local, args[0], depth)
                : undefined;
        if (hint)
          return {
            k: "call",
            f: { k: "name", n: callee.text },
            i: 0,
            b: hint,
          };
      }
      const f = calleeDesc(local, callee, depth);
      // A callee not described (a parenthesized conversion type such as
      // `(*p.T)(x)`) keeps what is written in it.
      if (!f) return undescribed(local, callee, depth);
      return { k: "call", f, i: 0 };
    }
    case "type_conversion_expression": {
      const type = fieldOf(current, "type");
      if (!type) return { k: "unknown" };
      const f = typeNameDesc(local, type);
      return f ? { k: "call", f, i: 0 } : typedValue(local, type);
    }
    default:
      return { k: "unknown" };
  }
}
/**
 * A callee that is not described: what is written in it, and for a name
 * under `*` (`(*T)(x)`, `(**p.T)(x)`) how many `*` there are.
 */
export function undescribed(local: LocalScopes, callee: Node, depth = 0): Desc {
  let current = unparen(callee);
  let stars = 0;
  for (;;) {
    if (
      current.type === "unary_expression" &&
      current.children[0]?.text === "*"
    ) {
      const operand = fieldOf(current, "operand");
      if (!operand) break;
      current = unparen(operand);
    } else if (current.type === "pointer_type") {
      const inner = named(current)[0];
      if (!inner) break;
      current = unparen(inner);
    } else break;
    stars++;
  }
  const name = [
    "identifier",
    "selector_expression",
    "type_identifier",
    "qualified_type",
  ].includes(current.type);
  // A type declared in the function, or a type parameter: not a value.
  const bound = name ? lookupLocal(local, current.text) : undefined;
  return {
    k: "unknown",
    m: [bound?.k === "localtype" ? bound : describe(local, callee, depth)],
    ...(stars && name ? { p: stars } : {}),
  };
}
function calleeDesc(
  local: LocalScopes,
  callee: Node,
  depth: number,
): Desc | null {
  if (
    callee.type === "identifier" ||
    callee.type === "selector_expression" ||
    callee.type === "func_literal" ||
    callee.type === "call_expression"
  )
    return describe(local, callee, depth);
  if (callee.type === "index_expression") {
    const operand = fieldOf(callee, "operand");
    return operand ? calleeDesc(local, unparen(operand), depth) : null;
  }
  return null;
}
/** The grammar can parse table[key](v) as a generic conversion, a call
 * with type arguments or a call on an index expression. Only a single
 * argument that could also be a value needs disambiguating. */
export function indexedCallee(
  local: LocalScopes,
  x: Desc,
  index: Node | null,
): Desc {
  if (index?.type === "type_arguments") {
    const args = named(index);
    if (args.length !== 1) return x;
    index = named(args[0])[0] ?? null;
  }
  if (index?.type === "type_instantiation_expression") {
    const [base, argument, more] = named(index);
    if (!base || more) return x;
    index = argument ?? null;
  }
  // A star may be a pointer type or a dereference.
  while (
    index?.type === "pointer_type" ||
    (index?.type === "unary_expression" && index.children[0]?.text === "*")
  )
    index = named(index)[0] ?? null;
  // `Box[int]` is a type exactly when `Box` is; so is `held[i]` a value.
  while (
    index?.type === "generic_type" ||
    index?.type === "index_expression" ||
    index?.type === "type_instantiation_expression"
  )
    index = named(index)[0] ?? null;
  if (index?.type === "identifier" || index?.type === "type_identifier") {
    const bound = lookupLocal(local, index.text);
    if (bound?.k === "localtype") return x;
    if (!bound) return { k: "inst", x, arg: { k: "name", n: index.text } };
  } else if (
    index?.type === "qualified_type" ||
    index?.type === "selector_expression"
  ) {
    const arg =
      index.type === "qualified_type"
        ? typeNameDesc(local, index)
        : describe(local, index);
    if (arg?.k === "sel" && arg.x.k === "name" && !lookupLocal(local, arg.x.n))
      return { k: "inst", x, arg };
  } else if (index && TYPE_NODES.has(index.type)) return x;
  return { k: "inst", x };
}

/** Keep a possible call target separate from the declared or element type.
 * Capture every right-hand side before a grouped declaration binds any name. */
export function callInitializers(
  local: LocalScopes,
  values: Node[],
  descs: Desc[],
  type: Node | null,
): (Desc | undefined)[] | undefined {
  const typed = type?.type === "function_type";
  if (values.length !== descs.length || (type && !typed)) return;
  if (
    !typed &&
    !values.some(
      (value) =>
        value.type === "index_expression" ||
        value.type === "type_instantiation_expression",
    )
  )
    return;
  return values.map((value, i) => {
    if (value.type === "type_instantiation_expression") {
      const base = fieldOf(value, "type");
      return base
        ? (conversionCallee(local, base, value) ?? undefined)
        : undefined;
    }
    const d = typed ? describe(local, value) : descs[i]!;
    if (
      value.type === "index_expression" &&
      d.k === "elem" &&
      (d.x.k === "name" || (d.x.k === "sel" && d.x.x.k === "name"))
    )
      return indexedCallee(local, d.x, fieldOf(value, "index"));
    return typed ? d : undefined;
  });
}

export function conversionCallee(
  local: LocalScopes,
  base: Node,
  args: Node | null,
): Desc | null {
  const f = typeNameDesc(local, base);
  if (!args) return f;
  const binding = lookupLocal(local, base.text);
  if (binding?.k === "ref") return { k: "inst", x: binding };
  if (f?.k === "sel" && f.x.k === "name" && lookupLocal(local, f.x.n))
    return { k: "opaque" };
  return f && indexedCallee(local, f, args);
}

function typeNameDesc(local: LocalScopes, type: Node): Desc | null {
  const current =
    type.type === "generic_type" ? (fieldOf(type, "type") ?? type) : type;
  if (current.type === "type_identifier") {
    if (lookupLocal(local, current.text)) return null;
    if (PREDECLARED_TYPES.has(current.text)) return null;
    return { k: "name", n: current.text };
  }
  if (current.type === "qualified_type") {
    const pkg = fieldOf(current, "package");
    const name = fieldOf(current, "name");
    return pkg && name
      ? { k: "sel", x: { k: "name", n: pkg.text }, n: name.text }
      : null;
  }
  return null;
}
