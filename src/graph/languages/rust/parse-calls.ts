// SPDX-License-Identifier: MIT
// Call links: a written call expression, or a call in a macro invocation's
// argument tokens, with the receiver, binding and impl facts the resolver
// needs to choose its target.
import type { SyntaxNode as Node } from "../../syntax-tree.js";
import type { Json } from "../../types.js";
import type { argumentCalls } from "./macro-rules.js";
import type { ReceiverType } from "./parse-bindings.js";
import { parameterBounds } from "./parse-bounds.js";
import type { ParseContext } from "./parse-context.js";
import { arity, compact, field, receiverInfo } from "./parse-syntax.js";

export function createCallLinks(cx: ParseContext) {
  const { text, bindings, receiverData, chainData } = cx;
  const { link } = cx.linker;
  const { argumentSyntax, genericBindings, genericShadow } = cx.memo;
  const { called } = cx.locals;
  /**
   * A call written in a macro invocation's argument tokens. The link data
   * mirrors a `call_expression` at the same place; `macroArguments` names
   * the invocations whose expansion must be proved to evaluate these
   * tokens as an expression, else the resolver leaves it unverified.
   */
  function tokenCall(
    call: ReturnType<typeof argumentCalls>[number],
    owner: string,
    scope: string,
    fn: Node | null,
    implType: string,
    implNode: Node | null,
    implScope: string,
  ) {
    const anchor = call.anchor;
    const empty = {
      blocked: new Set<string>(),
      types: new Map<string, ReceiverType>(),
      invalidated: false,
      conditional: new Set<string>(),
    };
    const macroData = {
      macroArguments: call.macros,
      macroArgumentNames: call.macroNames,
    };
    const range = { start: call.start, end: call.end };
    const targetName = text.slice(call.start, call.end).replace(/\br#/g, "");
    const impl = { type: implType, node: implNode, scope: implScope };
    if (call.method) {
      const receiver = call.receiver;
      const name = receiver ? compact(receiver.text) : "";
      const b = fn && receiver ? bindings(fn, receiver, name) : empty;
      const old = fn && receiver ? bindings(fn, receiver, name, true) : b;
      const self = name === "self";
      const receiverType = !receiver
        ? ""
        : self
          ? b.invalidated
            ? ""
            : implType
          : (b.types.get(name)?.name ?? "");
      link(
        anchor,
        owner,
        scope,
        "calls",
        targetName,
        {
          genericBindings: genericBindings(fn ?? anchor),
          argumentCount: call.argumentCount,
          argumentMinimum: call.argumentCount,
          method: call.method,
          ...(!!receiverType && (self ? old.invalidated : !old.types.has(name))
            ? { stdFallbackReceiverUnknown: true }
            : {}),
          receiverType,
          receiverArgumentSyntax: self
            ? argumentSyntax(implNode && field(implNode, "type"))
            : (b.types.get(name)?.argumentSyntax ?? "[]"),
          receiverBorrow: self
            ? receiverInfo(fn).borrow
            : (b.types.get(name)?.borrow ?? "owned"),
          receiverMutable: self
            ? receiverInfo(fn).mutable
            : (b.types.get(name)?.mutable ?? false),
          implKey: implNode ? `item:${implNode.startIndex}` : "",
          typeScope: self ? implScope : (b.types.get(name)?.scope ?? scope),
          implType,
          implScope,
          blocked:
            !receiverType ||
            genericShadow(anchor, receiverType.split("::")[0]!),
          // A local with no written type: its value's recipe, as outside
          // the macro (the arguments' expansion is proved separately).
          ...(!receiverType && !self && fn && receiver?.type === "identifier"
            ? receiverData(receiver, fn, scope, impl)
            : fn && call.chain
              ? chainData(call.chain, fn, scope, impl)
              : {}),
          ...macroData,
        },
        range,
      );
      return;
    }
    const path = call.path!.join("::");
    const head = compact(call.path![0]!);
    const b = fn ? bindings(fn, anchor, head) : empty;
    const old = fn ? bindings(fn, anchor, head, true) : b;
    const callee =
      anchor.type === "identifier" &&
      path === head &&
      call.start === anchor.startIndex
        ? called(fn, owner, anchor, head)
        : { kind: "calls", data: {} };
    link(
      anchor,
      owner,
      scope,
      callee.kind,
      path,
      {
        ...(old.blocked.has(head) && !b.blocked.has(head)
          ? { stdFallbackBlocked: true }
          : {}),
        ...(old.conditional.has(head) && !b.conditional.has(head)
          ? { stdFallbackConditional: true }
          : {}),
        pathSyntax: path,
        pathArgumentSyntax: "[]",
        implArgumentSyntax: argumentSyntax(implNode && field(implNode, "type")),
        genericBindings: genericBindings(fn ?? anchor),
        argumentCount: call.argumentCount,
        argumentMinimum: call.argumentCount,
        ...(b.conditional.has(head) ? { conditionalBinding: true } : {}),
        blocked: b.blocked.has(head) || genericShadow(anchor, head),
        implType,
        implScope,
        implKey: implNode ? `item:${implNode.startIndex}` : "",
        ...callee.data,
        ...macroData,
      },
      range,
    );
  }
  /**
   * The bounds of the type parameters written as a receiver type's
   * arguments (`Decoder<R>`), from where each is declared: what a generic
   * impl's predicates are proved against.
   */
  function argumentBounds(
    at: Node,
    receiverType: string,
  ): Record<string, Json> {
    const t = compact(receiverType);
    const open = t.indexOf("<");
    if (open < 0 || !t.endsWith(">")) return {};
    const args: string[] = [];
    let depth = 0,
      start = open + 1;
    for (let i = start; i < t.length - 1; i++) {
      const c = t[i]!;
      if ("<([".includes(c)) depth++;
      else if (">)]".includes(c)) depth--;
      else if (c === "," && depth === 0) {
        args.push(t.slice(start, i));
        start = i + 1;
      }
    }
    args.push(t.slice(start, -1));
    const out: Record<string, Json> = {};
    for (const arg of args) {
      if (
        !/^[_\p{ID_Start}][_\p{ID_Continue}]*$/u.test(arg) ||
        !genericShadow(at, arg)
      )
        continue;
      const relaxed = { unsized: false };
      const bounds = parameterBounds(
        at,
        arg,
        (x) => cx.lexicalScopes.get(x.id),
        relaxed,
      );
      if (bounds) out[arg] = { bounds, unsized: relaxed.unsized };
    }
    return Object.keys(out).length ? { receiverArgumentBounds: out } : {};
  }
  /**
   * The typing recipe of an associated function call's one argument
   * (`Type::from(x)`): the argument's type can select the impl of a generic
   * trait. Absent when the recipe differs under a macro statement.
   */
  function argumentData(
    n: Node,
    fn: Node | null,
    scope: string,
    impl: { type: string; node: Node | null; scope: string },
  ): Record<string, Json> {
    const args =
      field(n, "arguments")?.namedChildren.filter(
        (c) => !c.type.endsWith("comment") && c.type !== "attribute_item",
      ) ?? [];
    if (args.length !== 1) return {};
    const r = receiverData(args[0]!, fn, scope, impl);
    if (r.stdFallbackReceiverExprUnknown) return {};
    return r.receiverExpr
      ? { argumentExpr: r.receiverExpr }
      : r.receiverLiteralType
        ? { argumentLiteralType: r.receiverLiteralType }
        : {};
  }
  /** The link for a written `call_expression`. */
  function callLinks(
    n: Node,
    owner: string,
    scope: string,
    fn: Node | null,
    implType: string,
    implNode: Node | null,
    implScope: string,
  ) {
    let f = field(n, "function");
    if (f?.type === "generic_function") f = field(f, "function");
    if (f) {
      const b = fn
        ? bindings(
            fn,
            n,
            f.type === "field_expression"
              ? field(f, "value")!.text
              : f.text.split("::")[0]!,
          )
        : {
            blocked: new Set<string>(),
            types: new Map<string, ReceiverType>(),
            invalidated: false,
            conditional: new Set<string>(),
          };
      const old = fn
        ? bindings(
            fn,
            n,
            f.type === "field_expression"
              ? field(f, "value")!.text
              : f.text.split("::")[0]!,
            true,
          )
        : b;
      const fallbackBlocked = old.blocked.has(compact(f.text.split("::")[0]!));
      if (f.type === "field_expression") {
        const receiver = field(f, "value")!;
        const method = field(f, "field")!;
        const receiverType =
          receiver.text === "self"
            ? b.invalidated
              ? ""
              : implType
            : (b.types.get(compact(receiver.text))?.name ??
              (receiver.type === "struct_expression"
                ? (field(receiver, "name")?.text ?? "")
                : ""));
        link(f, owner, scope, "calls", f.text.replace(/\br#/g, ""), {
          genericBindings: genericBindings(fn ?? n),
          argumentCount: arity(field(n, "arguments")).maximum,
          argumentMinimum: arity(field(n, "arguments")).minimum,
          method: method.text,
          ...(!!receiverType &&
          receiver.type !== "struct_expression" &&
          (receiver.text === "self"
            ? old.invalidated
            : !old.types.has(compact(receiver.text)))
            ? { stdFallbackReceiverUnknown: true }
            : {}),
          receiverType,
          receiverArgumentSyntax:
            receiver.text === "self"
              ? argumentSyntax(implNode && field(implNode, "type"))
              : (b.types.get(compact(receiver.text))?.argumentSyntax ??
                argumentSyntax(
                  receiver.type === "struct_expression"
                    ? field(receiver, "name")
                    : null,
                )),
          receiverBorrow:
            receiver.text === "self"
              ? receiverInfo(fn).borrow
              : (b.types.get(compact(receiver.text))?.borrow ?? "owned"),
          receiverMutable:
            receiver.text === "self"
              ? receiverInfo(fn).mutable
              : (b.types.get(compact(receiver.text))?.mutable ?? false),
          implKey: implNode ? `item:${implNode.startIndex}` : "",
          typeScope:
            receiver.text === "self"
              ? implScope
              : (b.types.get(compact(receiver.text))?.scope ?? scope),
          implType,
          implScope,
          blocked:
            !receiverType || genericShadow(n, receiverType.split("::")[0]!),
          ...(receiver.text !== "self" &&
          receiverType &&
          genericShadow(n, receiverType)
            ? {
                receiverBounds:
                  parameterBounds(n, compact(receiverType), (x) =>
                    cx.lexicalScopes.get(x.id),
                  ) ?? [],
              }
            : {}),
          ...(receiver.text !== "self" && receiverType
            ? argumentBounds(n, receiverType)
            : {}),
          ...(receiver.type === "struct_expression"
            ? { receiverStructLiteral: true }
            : {}),
          ...(receiverType
            ? {}
            : receiverData(receiver, fn, scope, {
                type: implType,
                node: implNode,
                scope: implScope,
              })),
        });
      } else {
        const callee =
          f.type === "identifier"
            ? called(fn, owner, n, f.text)
            : { kind: "calls", data: {} };
        link(f, owner, scope, callee.kind, compact(f.text), {
          ...(fallbackBlocked && !b.blocked.has(compact(f.text.split("::")[0]!))
            ? { stdFallbackBlocked: true }
            : {}),
          ...(old.conditional.has(compact(f.text.split("::")[0]!)) &&
          !b.conditional.has(compact(f.text.split("::")[0]!))
            ? { stdFallbackConditional: true }
            : {}),
          pathSyntax: f.text,
          pathArgumentSyntax: argumentSyntax(field(f, "path")),
          implArgumentSyntax: argumentSyntax(
            implNode && field(implNode, "type"),
          ),
          genericBindings: genericBindings(fn ?? n),
          argumentCount: arity(field(n, "arguments")).maximum,
          argumentMinimum: arity(field(n, "arguments")).minimum,
          ...(b.conditional.has(compact(f.text.split("::")[0]!))
            ? { conditionalBinding: true }
            : {}),
          blocked:
            b.blocked.has(compact(f.text.split("::")[0]!)) ||
            genericShadow(n, f.text.split("::")[0]!),
          implType,
          implScope,
          implKey: implNode ? `item:${implNode.startIndex}` : "",
          ...callee.data,
          ...(f.type === "scoped_identifier"
            ? argumentData(n, fn, scope, {
                type: implType,
                node: implNode,
                scope: implScope,
              })
            : {}),
        });
      }
    }
  }
  return { tokenCall, callLinks };
}
