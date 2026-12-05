// SPDX-License-Identifier: MIT
// C-10 receiver recipes: a method call receiver with no written type as a
// small typed expression the resolver evaluates against declarations.
import type { Node } from "web-tree-sitter";
import type { Json } from "../../types.js";
import type { Bindings } from "./parse-bindings.js";
import type { SyntaxMemo } from "./parse-memo.js";
import {
  arity,
  compact,
  field,
  genericShadow,
  receiverInfo,
} from "./parse-syntax.js";

type Recipe = Record<string, Json>;
const gap = (w: string): Recipe => ({ k: "?", w });
/** Stored recipes omit empty fields; the resolver reads them as empty. */
function trimRecipe(r: Recipe): Recipe {
  const out: Recipe = {};
  for (const [k, v] of Object.entries(r))
    if (v !== "")
      out[k] =
        k === "e" && v && typeof v === "object" ? trimRecipe(v as Recipe) : v;
  return out;
}

export function createReceiverRecipes(
  bindings: Bindings,
  memo: SyntaxMemo,
  lexicalScopes: Map<number, string>,
) {
  const { argumentSyntax, genericBindings, macroAround } = memo;
  /**
   * C-10: a receiver expression as a small typed recipe that the resolver
   * evaluates against declarations. Only syntax whose type follows from
   * written declarations is described; anything else names its gap.
   */
  function recipe(
    n: Node,
    fn: Node | null,
    sc: string,
    impl: { type: string; node: Node | null; scope: string },
    conservative: boolean,
    budget: { nodes: number },
    depth = 0,
  ): Recipe {
    if (--budget.nodes < 0 || depth > 24) return gap("receiver-too-long");
    const next = (x: Node | null | undefined, s = sc) =>
      x
        ? recipe(x, fn, s, impl, conservative, budget, depth + 1)
        : gap("syntax");
    switch (n.type) {
      case "parenthesized_expression":
        return next(n.namedChildren.find((c) => !c.type.endsWith("comment")));
      case "reference_expression": {
        const inner = next(field(n, "value"));
        return inner.k === "?"
          ? inner
          : {
              k: "ref",
              m: n.namedChildren.some((c) => c.type === "mutable_specifier"),
              e: inner,
            };
      }
      case "unary_expression": {
        if (n.children[0]?.type !== "*") return gap("operator");
        const inner = next(n.namedChildren[0]);
        return inner.k === "?" ? inner : { k: "deref", e: inner };
      }
      case "try_expression":
      case "await_expression": {
        const inner = next(n.namedChildren[0]);
        return inner.k === "?"
          ? inner
          : { k: n.type === "try_expression" ? "try" : "await", e: inner };
      }
      case "self": {
        if (!fn) return gap("syntax");
        const info = receiverInfo(fn);
        if (
          !impl.type ||
          bindings(fn, n, "self", conservative).invalidated ||
          !["owned", "shared", "mutable"].includes(info.borrow)
        )
          return gap("self-type");
        return {
          k: "type",
          t: impl.type,
          s: impl.scope,
          a: argumentSyntax(impl.node && field(impl.node, "type")),
          b: info.borrow,
          mu: info.mutable || info.borrow !== "owned",
          g: genericBindings(fn),
        };
      }
      case "identifier": {
        if (!fn) return gap("non-local-value");
        const name = compact(n.text);
        const b = bindings(fn, n, name, conservative),
          x = b.binding;
        // A capitalised name that is no local may be a unit struct value
        // (`let a = A;`); a block-level item that shadows a parameter is not
        // typed this way.
        if (
          /^[A-Z]/.test(name) &&
          !b.blocked.has(name) &&
          !b.invalidated &&
          !genericShadow(n, name)
        )
          return { k: "u", p: name, s: sc };
        if (!b.blocked.has(name) || !x) return gap("non-local-value");
        if (!x.node || x.macro || b.invalidated || b.conditional.has(name))
          return gap("binding-unproved");
        const typed = b.types.get(name);
        if (typed) {
          if (typed.name.includes("<") && /\bimpl\b|\bdyn\b/.test(typed.name))
            return gap("annotation-shape");
          return {
            k: "type",
            t: typed.name,
            s: typed.scope,
            a: typed.argumentSyntax,
            b: typed.borrow,
            mu: typed.mutable || typed.borrow === "mutable",
            g: genericBindings(fn),
          };
        }
        const annotation = x.type;
        const slice = annotation && field(annotation, "type");
        if (
          annotation?.type === "reference_type" &&
          slice?.type === "array_type" &&
          !field(slice, "length") &&
          [
            "type_identifier",
            "scoped_type_identifier",
            "primitive_type",
          ].includes(field(slice, "element")?.type ?? "")
        )
          return {
            k: "type",
            t: annotation.text,
            s: lexicalScopes.get(annotation.id) ?? "",
            b: "owned",
            g: genericBindings(fn),
          };
        if (x.type) return gap("annotation-shape");
        const owner = x.pattern.parent;
        if (x.pattern.type !== "identifier")
          return gap(
            owner?.type === "let_declaration"
              ? "destructured"
              : "pattern-binding",
          );
        if (owner?.type === "parameter")
          return gap(
            owner.parent?.parent?.type === "closure_expression"
              ? "closure-parameter"
              : "parameter-shape",
          );
        if (owner?.type === "closure_parameters")
          return gap("closure-parameter");
        if (owner?.type === "for_expression") return gap("iterator-item");
        if (owner?.type !== "let_declaration") return gap("pattern-binding");
        const value = field(owner, "value");
        if (!value) return gap("uninitialized");
        const inner = next(value, lexicalScopes.get(value.id) ?? sc);
        if (inner.k === "?") return inner;
        return {
          ...inner,
          ...(owner.namedChildren.some((c) => c.type === "mutable_specifier")
            ? {}
            : { im: true }),
        };
      }
      case "field_expression": {
        const name = field(n, "field");
        const inner = next(field(n, "value"));
        if (inner.k === "?") return inner;
        return name
          ? { k: "f", e: inner, n: compact(name.text) }
          : gap("syntax");
      }
      case "struct_expression": {
        const name = field(n, "name");
        if (!name) return gap("syntax");
        if (compact(name.text) === "Self")
          return impl.type
            ? {
                k: "type",
                t: impl.type,
                s: impl.scope,
                a: argumentSyntax(impl.node && field(impl.node, "type")),
                b: "owned",
                g: fn ? genericBindings(fn) : "",
              }
            : gap("self-type");
        if (name.type === "generic_type_with_turbofish")
          return gap("generic-call");
        return {
          k: "type",
          t: compact(name.text),
          s: sc,
          a: argumentSyntax(name),
          b: "owned",
          g: fn ? genericBindings(fn) : "",
          lit: true,
        };
      }
      case "call_expression": {
        const f = field(n, "function");
        const args = arity(field(n, "arguments"));
        if (!f) return gap("syntax");
        if (f.type === "generic_function") return gap("generic-call");
        if (f.type === "field_expression") {
          const inner = next(field(f, "value"));
          if (inner.k === "?") return inner;
          const method = field(f, "field");
          return method
            ? {
                k: "m",
                e: inner,
                n: compact(method.text),
                c: args.maximum,
                cm: args.minimum,
                g: fn ? genericBindings(fn) : "",
              }
            : gap("syntax");
        }
        if (!["identifier", "scoped_identifier"].includes(f.type))
          return gap("call-expression");
        const head = compact(f.text.split("::")[0]!);
        if (
          fn &&
          (bindings(fn, n, head, conservative).blocked.has(head) ||
            bindings(fn, n, head, conservative).conditional.has(head))
        )
          return gap("closure-call");
        if (genericShadow(n, head)) return gap("generic-call");
        return {
          k: "p",
          p: compact(f.text),
          s: sc,
          pa: argumentSyntax(field(f, "path")),
          c: args.maximum,
          cm: args.minimum,
          g: fn ? genericBindings(fn) : "",
          it: impl.type,
          is: impl.scope,
          ik: impl.node ? `item:${impl.node.startIndex}` : "",
          ia: argumentSyntax(impl.node && field(impl.node, "type")),
        };
      }
      case "macro_invocation":
        return gap("macro");
      case "index_expression":
        return gap("index");
      case "closure_expression":
        return gap("closure");
      case "string_literal":
      case "raw_string_literal":
      case "integer_literal":
      case "float_literal":
      case "boolean_literal":
      case "char_literal":
      case "array_expression":
      case "tuple_expression":
        return gap("literal");
      case "if_expression":
      case "match_expression":
      case "block":
      case "loop_expression":
      case "unsafe_block":
      case "async_block":
        return gap("control-flow");
      case "scoped_identifier":
        return gap("path-value");
      default:
        return gap(n.type.replace(/_expression$/, ""));
    }
  }
  /** Receiver recipe data for a method call link with no written type. */
  function receiverData(
    receiver: Node,
    fn: Node | null,
    scope: string,
    impl: { type: string; node: Node | null; scope: string },
  ): Record<string, Json> {
    const r = recipe(receiver, fn, scope, impl, false, { nodes: 48 });
    if (r.k === "?") {
      // A literal in receiver position has a language-defined type.
      // Do not infer the type of a local from a literal or erase a borrow
      // around it. Unsuffixed numbers can take their type from context.
      const literal =
        (receiver.type === "string_literal" && receiver.text.startsWith('"')) ||
        (receiver.type === "raw_string_literal" && /^r#*"/.test(receiver.text))
          ? "&str"
          : receiver.type === "char_literal" && receiver.text.startsWith("'")
            ? "char"
            : receiver.type === "integer_literal"
              ? (/([ui](?:8|16|32|64|128|size))$/.exec(receiver.text)?.[1] ??
                /^\d[\d_]*(f32|f64)$/.exec(receiver.text)?.[1])
              : receiver.type === "float_literal"
                ? /(f32|f64)$/.exec(receiver.text)?.[1]
                : undefined;
      return {
        // Every gap recipe names its gap as a string (`gap`).
        receiverGap: typeof r.w === "string" ? r.w : "",
        ...(literal ? { receiverLiteralType: literal } : {}),
      };
    }
    const old =
      fn && macroAround(receiver, fn)
        ? recipe(receiver, fn, scope, impl, true, { nodes: 48 })
        : r;
    return {
      receiverExpr: trimRecipe(r),
      ...(JSON.stringify(old) === JSON.stringify(r)
        ? {}
        : { stdFallbackReceiverExprUnknown: true }),
    };
  }
  return receiverData;
}
