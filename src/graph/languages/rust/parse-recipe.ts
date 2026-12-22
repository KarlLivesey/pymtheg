// SPDX-License-Identifier: MIT
// C-10 receiver recipes: a method call receiver with no written type as a
// small typed expression the resolver evaluates against declarations.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import { parentOf } from "./parse-parents.js";
import type { Json } from "../../types.js";
import type { Bindings } from "./parse-bindings.js";
import type { SyntaxMemo } from "./parse-memo.js";
import { inner, pieces } from "./macro-rules-tokens.js";
import { bindingRecipe } from "./parse-recipe-bindings.js";
import { standardMacroResult } from "./std-macro-table.js";
import {
  arity,
  compact,
  field,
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

/** A literal's language-defined type, if it has one without context. */
function literalType(n: Node): string | undefined {
  return (n.type === "string_literal" && n.text.startsWith('"')) ||
    (n.type === "raw_string_literal" && /^r#*"/.test(n.text))
    ? "&str"
    : n.type === "char_literal" && n.text.startsWith("'")
      ? "char"
      : n.type === "integer_literal"
        ? (/([ui](?:8|16|32|64|128|size))$/.exec(n.text)?.[1] ??
          /^\d[\d_]*(f32|f64)$/.exec(n.text)?.[1])
        : n.type === "float_literal"
          ? /(f32|f64)$/.exec(n.text)?.[1]
          : undefined;
}

export function createReceiverRecipes(
  bindings: Bindings,
  memo: SyntaxMemo,
  lexicalScopes: Map<number, string>,
) {
  const { argumentSyntax, genericBindings, genericShadow, macroAround } = memo;
  /**
   * C-10: a receiver expression as a small typed recipe that the resolver
   * evaluates against declarations. Only syntax whose type follows from
   * written declarations is described; anything else names its gap.
   */
  /** A written type (a closure parameter's or a destructured parameter's). */
  function typeRecipe(type: Node, fn: Node | null): Recipe {
    const borrowed = type.type === "reference_type";
    const nominal = borrowed ? field(type, "type") : type;
    if (!nominal) return gap("annotation-shape");
    return {
      k: "type",
      t: compact(nominal.text),
      s: lexicalScopes.get(type.id) ?? "",
      a: argumentSyntax(nominal),
      b: borrowed
        ? type.namedChildren.some((c) => c.type === "mutable_specifier")
          ? "mutable"
          : "shared"
        : "owned",
      g: fn ? genericBindings(fn) : "",
    };
  }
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
        const owner = parentOf(x.pattern);
        if (
          x.pattern.type !== "identifier" ||
          owner?.type !== "let_declaration"
        ) {
          // A plain function parameter without a written type is a shape the
          // grammar allows only in patterns; other bindings follow their value.
          if (
            owner?.type === "parameter" &&
            parentOf(parentOf(owner))?.type !== "closure_expression" &&
            x.pattern.type === "identifier"
          )
            return gap("parameter-shape");
          return bindingRecipe(
            x,
            sc,
            (v) => next(v, lexicalScopes.get(v.id) ?? sc),
            (t) => typeRecipe(t, fn),
          );
        }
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
        // A turbofish (`Vec::<u8>::new()`, `parse::<u32>`) names the same
        // item as its plain path; the resolver reads the path without it.
        const target = f.type === "generic_function" ? field(f, "function") : f;
        if (!target) return gap("generic-call");
        if (target.type === "field_expression") {
          const inner = next(field(target, "value"));
          if (inner.k === "?") return inner;
          const method = field(target, "field");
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
        if (!["identifier", "scoped_identifier"].includes(target.type))
          return gap(
            f.type === "generic_function" ? "generic-call" : "call-expression",
          );
        const head = compact(target.text.split("::")[0]!);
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
      case "macro_invocation": {
        // A standard macro whose result has one type head: the resolver
        // types it once the name is proved the standard macro at the site.
        const m = field(n, "macro");
        const name = m ? compact(m.text) : "";
        const bare = /^(?:(?:::)?(?:std|core|alloc)::)?([a-z_]+)$/.exec(name);
        return m && bare && standardMacroResult(bare[1]!)
          ? { k: "mac", n: name, o: m.startIndex, s: sc }
          : gap("macro");
      }
      case "index_expression":
        return gap("index");
      case "closure_expression":
        return gap("closure");
      case "string_literal":
      case "raw_string_literal":
      case "integer_literal":
      case "float_literal":
      case "char_literal": {
        // A literal's type is the language's, except an unsuffixed number,
        // which takes its type from context.
        const type = literalType(n);
        return type
          ? {
              k: "type",
              t: type === "&str" ? "str" : type,
              s: sc,
              b: type === "&str" ? "shared" : "owned",
              g: fn ? genericBindings(fn) : "",
            }
          : gap("literal");
      }
      case "boolean_literal":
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
        // A path value (`m::CONST`, `crate::A`): typed from its item.
        return { k: "u", p: compact(n.text), s: sc };
      default:
        return gap(n.type.replace(/_expression$/, ""));
    }
  }
  /**
   * A receiver chain written in macro argument tokens (`a.b().c`,
   * `Path::new(x).d()`, `f(x)?`), read as the same recipe its expression
   * would give: a head (local, `self`, or path call), then fields, method
   * calls and `?`. Anything else is a gap.
   */
  function tokenRecipe(
    chain: Node[],
    fn: Node | null,
    sc: string,
    impl: { type: string; node: Node | null; scope: string },
    conservative: boolean,
  ): Recipe {
    const isSegment = (n: Node | undefined) =>
      !!n && ["identifier", "self", "super", "crate"].includes(n.type);
    const isCall = (n: Node | undefined) =>
      !!n && n.type === "token_tree" && n.children[0]?.type === "(";
    const count = (n: Node) => {
      const parts = pieces(inner(n), false).filter((p) => p.length).length;
      return { c: parts, cm: parts };
    };
    const head = chain[0];
    if (!isSegment(head)) return gap("syntax");
    let i = 0;
    while (chain[i + 1]?.type === "::" && isSegment(chain[i + 2])) i += 2;
    let r: Recipe;
    if (isCall(chain[i + 1])) {
      const name = compact(head!.text);
      if (
        fn &&
        (bindings(fn, head!, name, conservative).blocked.has(name) ||
          bindings(fn, head!, name, conservative).conditional.has(name))
      )
        return gap("closure-call");
      if (genericShadow(head!, name)) return gap("generic-call");
      r = {
        k: "p",
        p: chain
          .slice(0, i + 1)
          .map((n) => compact(n.text))
          .join(""),
        s: sc,
        pa: "[]",
        ...count(chain[i + 1]!),
        g: fn ? genericBindings(fn) : "",
        it: impl.type,
        is: impl.scope,
        ik: impl.node ? `item:${impl.node.startIndex}` : "",
        ia: argumentSyntax(impl.node && field(impl.node, "type")),
      };
      i += 2;
    } else if (i > 0) {
      r = {
        k: "u",
        p: chain
          .slice(0, i + 1)
          .map((n) => compact(n.text))
          .join(""),
        s: sc,
      };
      i += 1;
    } else {
      r = recipe(head!, fn, sc, impl, conservative, { nodes: 48 });
      i = 1;
    }
    while (i < chain.length && r.k !== "?") {
      const t = chain[i]!;
      if (t.type === "?") {
        r = { k: "try", e: r };
        i += 1;
        continue;
      }
      const name = chain[i + 1];
      if (
        t.type !== "." ||
        !name ||
        !["identifier", "integer_literal"].includes(name.type)
      )
        return gap(t.type === "token_tree" ? "index" : "syntax");
      if (isCall(chain[i + 2]) && name.type === "identifier") {
        r = {
          k: "m",
          e: r,
          n: compact(name.text),
          ...count(chain[i + 2]!),
          g: fn ? genericBindings(fn) : "",
        };
        i += 3;
      } else {
        r = { k: "f", e: r, n: compact(name.text) };
        i += 2;
      }
    }
    return r;
  }
  /** Receiver recipe data for a method call whose receiver is a token chain. */
  function chainData(
    chain: Node[],
    fn: Node | null,
    scope: string,
    impl: { type: string; node: Node | null; scope: string },
  ): Record<string, Json> {
    const r = tokenRecipe(chain, fn, scope, impl, false);
    // A gap keeps the call as it was: no receiver facts.
    if (r.k === "?") return {};
    return recipeData(
      r,
      () => tokenRecipe(chain, fn, scope, impl, true),
      chain[0]!,
      fn,
    );
  }
  /** Receiver recipe data for a method call link with no written type. */
  function receiverData(
    receiver: Node,
    fn: Node | null,
    scope: string,
    impl: { type: string; node: Node | null; scope: string },
  ): Record<string, Json> {
    // A literal receiver keeps its own record (`receiverLiteralType`).
    const r = /_literal$/.test(receiver.type)
      ? gap("literal")
      : recipe(receiver, fn, scope, impl, false, { nodes: 48 });
    if (r.k === "?") {
      // A literal in receiver position has a language-defined type.
      // Do not infer the type of a local from a literal or erase a borrow
      // around it. Unsuffixed numbers can take their type from context.
      const literal = literalType(receiver);
      return {
        // Every gap recipe names its gap as a string (`gap`).
        receiverGap: typeof r.w === "string" ? r.w : "",
        ...(literal ? { receiverLiteralType: literal } : {}),
      };
    }
    return recipeData(
      r,
      () => recipe(receiver, fn, scope, impl, true, { nodes: 48 }),
      receiver,
      fn,
    );
  }
  /** A recipe as link data, marking one that differs under a macro statement. */
  function recipeData(
    r: Recipe,
    conservative: () => Recipe,
    at: Node,
    fn: Node | null,
  ): Record<string, Json> {
    const old = fn && macroAround(at, fn) ? conservative() : r;
    return {
      receiverExpr: trimRecipe(r),
      ...(JSON.stringify(old) === JSON.stringify(r)
        ? {}
        : { stdFallbackReceiverExprUnknown: true }),
    };
  }
  return { receiverData, chainData };
}
