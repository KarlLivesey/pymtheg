// SPDX-License-Identifier: MIT
// Statement checking for flow bodies and cancellation handlers.
import { outcomeHandled } from "../shared/judgements.js";
import type { Callable, Expr, Stmt } from "../language/ast.js";
import { exprChildren, expressions, nodeKey } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import {
  add,
  bind,
  expect,
  lookup,
  resolve,
  withFloors,
  type CheckContext,
  type Env,
} from "./core-context.js";
import {
  expression,
  invocation,
  matchArms,
  passOn,
} from "./core-expressions.js";
import {
  callable,
  errorType,
  primitive,
  variants,
  type Type,
} from "./core-types.js";
function consumes(name: string, body: Stmt[]): boolean {
  for (const s of body) {
    if (
      (s.kind === "match" ||
        s.kind === "try" ||
        s.kind === "return" ||
        s.kind === "propagate") &&
      s.expr.kind === "name" &&
      s.expr.name === name
    )
      return true;
    if (s.kind === "if" && consumes(name, s.yes) && consumes(name, s.no))
      return true;
    if (s.kind === "return" || s.kind === "propagate") return false;
  }
  return false;
}
/** A match expression on a named result handles that result's outcomes. */
function forgetMatched(e: Expr, pending: Map<string, unknown>): void {
  if (e.kind === "match" && e.expr.kind === "name") pending.delete(e.expr.name);
  for (const child of exprChildren(e)) forgetMatched(child, pending);
}
export function statements(
  ctx: CheckContext,
  body: Stmt[],
  env: Env,
  owner: Callable,
  bodySpan?: Span,
): boolean {
  let terminated = false;
  const pending = new Map<string, { type: Type; span: Span }>();
  for (const s of body) {
    if (terminated) {
      add(
        ctx,
        "C001",
        "Unreachable statement after return",
        s.span,
        [],
        "warning",
      );
      break;
    }
    switch (s.kind) {
      case "let": {
        const declared = s.type ? resolve(ctx, s.type, owner) : undefined;
        let t = expression(ctx, s.expr, env, owner, declared);
        if (declared) {
          expect(ctx, t, declared, s.expr.span, [s.type!.span]);
          t = declared;
        }
        bind(ctx, env, s.name, t, s.span);
        if (s.mutable)
          env.set(s.name, { type: t, span: s.span, mutable: true });
        break;
      }
      case "assign": {
        const local = env.get(s.name),
          at = s.nameSpan ?? s.span;
        const t = expression(ctx, s.expr, env, owner, local?.type);
        if (!local) add(ctx, "N002", `Unknown local ${s.name}`, at);
        else if (!local.mutable)
          add(
            ctx,
            "N001",
            `${s.name} is not mutable; declare it with let mut ${s.name} = ...;`,
            at,
            [local.span],
          );
        else {
          expect(ctx, t, local.type, s.expr.span, [local.span]);
          env.set(s.name, {
            type: local.type,
            span: local.span,
            mutable: true,
          });
        }
        break;
      }
      case "try": {
        const t = expression(ctx, s.expr, env, owner),
          expected = resolve(ctx, owner.result, owner);
        if (t.kind !== "error" && t.kind !== "result")
          add(ctx, "T002", "? needs a Result value", s.expr.span);
        else if (expected.kind !== "result" && expected.kind !== "error")
          add(
            ctx,
            "T002",
            "? passes an error on, so the flow must return a Result",
            s.span,
            [owner.result.span],
          );
        else if (t.kind === "result")
          passOn(ctx, t, expected, s.expr.span, [owner.result.span], true);
        bind(ctx, env, s.name, t.kind === "result" ? t.ok : errorType, s.span);
        if (s.expr.kind === "name") pending.delete(s.expr.name);
        break;
      }
      case "parallel": {
        // Branches start together, so none sees another's result: every
        // branch's arguments read the state before the block.
        const before: Env = new Map(env);
        if (s.each) {
          // The list (or count) is read once, before any call starts.
          const t = expression(ctx, s.each.count, env, owner);
          if (t.kind !== "list")
            expect(ctx, t, primitive("Nat"), s.each.count.span);
          bind(
            ctx,
            before,
            s.each.name,
            t.kind === "list" ? t.element : primitive("Nat"),
            s.each.nameSpan ?? s.span,
          );
          if (s.body.length !== 1)
            add(
              ctx,
              "C012",
              "A parallel for runs one call per element, for example call save(j) as r;",
              s.span,
            );
        }
        for (const b of s.body) {
          if (b.kind !== "invoke") {
            add(
              ctx,
              "C012",
              "Each branch of a parallel block is one call, for example call fetch(a) as x;",
              b.span,
            );
            continue;
          }
          const t = invocation(
            ctx,
            b.name,
            b.args,
            b.span,
            before,
            owner,
            false,
          );
          // A fan-out keeps no value per element: its calls' outcomes
          // combine into one, Ok or one failing call's error.
          const ok = variants(ctx.ir, t).get("Ok");
          if (
            s.each &&
            !(t.kind === "primitive" && t.name === "Unit") &&
            !(ok?.kind === "primitive" && ok.name === "Unit")
          )
            add(
              ctx,
              "C012",
              "Each call of a parallel for returns Unit or Result<Unit, E>: outcomes combine into one, and values per element are not collected",
              b.span,
            );
          if (b.binding) {
            bind(ctx, env, b.binding, t, b.span);
            if (variants(ctx.ir, t).size)
              pending.set(b.binding, { type: t, span: b.span });
          } else if (variants(ctx.ir, t).size)
            add(
              ctx,
              "C002",
              `Unhandled declared outcomes: ${[...variants(ctx.ir, t).keys()].join(", ")}`,
              b.span,
            );
        }
        if (!s.body.length)
          add(ctx, "C012", "A parallel block needs at least one call", s.span);
        break;
      }
      case "invoke": {
        const t = invocation(ctx, s.name, s.args, s.span, env, owner, false);
        if (s.binding) {
          bind(ctx, env, s.binding, t, s.span);
          if (variants(ctx.ir, t).size)
            pending.set(s.binding, { type: t, span: s.span });
        } else if (variants(ctx.ir, t).size)
          add(
            ctx,
            "C002",
            `Unhandled declared outcomes: ${[...variants(ctx.ir, t).keys()].join(", ")}`,
            s.span,
          );
        break;
      }
      case "if": {
        expect(
          ctx,
          expression(ctx, s.test, env, owner),
          primitive("Bool"),
          s.test.span,
        );
        const a = withFloors(ctx, [s.test], () =>
            statements(ctx, s.yes, new Map(env), owner, s.yesSpan),
          ),
          b = statements(ctx, s.no, new Map(env), owner, s.noSpan);
        terminated = a && b;
        break;
      }
      case "match": {
        let all = s.arms.length > 0;
        const { variants: vs, handled } = matchArms(
          ctx,
          expression(ctx, s.expr, env, owner),
          s.expr.span,
          s.arms,
          env,
          (arm, local, covers) => {
            // In an arm that cannot be Ok, the matched result is an error.
            const name = s.expr.kind === "name" ? s.expr.name : null,
              subject = name ? local.get(name) : undefined;
            if (name && subject && !covers.includes("Ok"))
              local.set(name, { ...subject, errorsOnly: true });
            all = statements(ctx, arm.body, local, owner, arm.bodySpan) && all;
          },
        );
        for (const v of vs.keys())
          if (!handled.has(v))
            add(ctx, "C002", `Unhandled declared outcome ${v}`, s.span);
        if (s.expr.kind === "name") pending.delete(s.expr.name);
        terminated = all && outcomeHandled(vs.keys(), handled);
        break;
      }
      case "while": {
        expect(
          ctx,
          expression(ctx, s.test, env, owner),
          primitive("Bool"),
          s.test.span,
        );
        if (s.bound)
          expect(
            ctx,
            expression(ctx, s.bound, env, owner),
            primitive("Nat"),
            s.bound.span,
          );
        statements(ctx, s.body, new Map(env), owner, s.bodySpan);
        break;
      }
      case "for":
      case "retry": {
        const t = expression(ctx, s.count, env, owner);
        if (t.kind !== "list") expect(ctx, t, primitive("Nat"), s.count.span);
        const local = new Map(env);
        if (s.kind === "for")
          bind(
            ctx,
            local,
            s.name,
            t.kind === "list" ? t.element : primitive("Nat"),
            s.span,
          );
        if (s.kind === "retry") {
          const tags = new Set(
            ctx.ir.declarations
              .filter(callable)
              .flatMap((d) => [
                ...variants(ctx.ir, resolve(ctx, d.result, d)).keys(),
              ]),
          );
          if (!tags.has(s.outcome))
            add(ctx, "C002", `Unknown retry outcome ${s.outcome}`, s.span);
          for (const e of [s.backoff?.base, s.backoff?.cap, s.within?.expr])
            if (e)
              expect(
                ctx,
                expression(ctx, e, env, owner),
                primitive("Duration"),
                e.span,
              );
        }
        statements(ctx, s.body, local, owner, s.bodySpan);
        break;
      }
      case "assert": {
        expect(
          ctx,
          expression(ctx, s.expr, env, owner),
          primitive("Bool"),
          s.expr.span,
        );
        break;
      }
      case "return": {
        const expected = resolve(ctx, owner.result, owner),
          t = expression(ctx, s.expr, env, owner, expected);
        expect(ctx, t, expected, s.expr.span, [owner.result.span]);
        if (s.expr.kind === "name") pending.delete(s.expr.name);
        terminated = true;
        break;
      }
      case "propagate": {
        const actual = expression(ctx, s.expr, env, owner),
          expected = resolve(ctx, owner.result, owner);
        passOn(
          ctx,
          actual,
          expected,
          s.expr.span,
          [owner.result.span],
          s.expr.kind === "name" && env.get(s.expr.name)?.errorsOnly,
        );
        if (s.expr.kind === "name") pending.delete(s.expr.name);
        terminated = true;
        break;
      }
      case "own": {
        const d = lookup(ctx, s.resource, s.span, owner);
        if (d?.kind === "resource") {
          bind(ctx, env, s.name, { kind: "nominal", id: d.id }, s.span);
          ctx.ir.info.set(nodeKey(s.span), {
            type: { kind: "nominal", id: d.id },
            target: d.id,
            local: s.name,
          });
        } else if (d)
          add(ctx, "T001", `${s.resource} is not a resource`, s.span, [d.span]);
        break;
      }
      case "move":
      case "transition":
        if (!env.has(s.name))
          add(ctx, "N002", `Unknown resource ${s.name}`, s.span);
        else {
          const type = env.get(s.name)!.type;
          ctx.ir.info.set(nodeKey(s.span), {
            type,
            target: type.kind === "nominal" ? type.id : null,
            local: s.name,
          });
        }
        break;
      case "unknown":
        ctx.ir.holes.add(owner.id);
        add(
          ctx,
          "U001",
          `Unknown decision: ${s.reason}`,
          s.span,
          [],
          "warning",
        );
        break;
    }
    for (const e of expressions(s)) forgetMatched(e, pending);
  }
  for (const [name, v] of pending)
    if (!consumes(name, body))
      add(
        ctx,
        "C002",
        `Result ${name} has unhandled declared outcomes: ${[...variants(ctx.ir, v.type).keys()].join(", ")}`,
        v.span,
      );
  if (bodySpan) {
    const bindings: { name: string; resourceId: string }[] = [];
    let total = 0;
    for (const [name, { type }] of env) {
      if (
        type.kind === "nominal" &&
        ctx.ir.symbols.get(type.id)?.kind === "resource"
      ) {
        total++;
        if (bindings.length < 100) bindings.push({ name, resourceId: type.id });
      }
    }
    ctx.ir.blockResources.set(nodeKey(bodySpan), { bindings, total });
  }
  return terminated;
}
