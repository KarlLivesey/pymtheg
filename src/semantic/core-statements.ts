// SPDX-License-Identifier: MIT
// Statement checking for flow bodies and cancellation handlers.
import { outcomeHandled } from "../shared/judgements.js";
import type { Callable, Stmt } from "../language/ast.js";
import { nodeKey, wildcard } from "../language/ast.js";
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
import { expression, invocation, variantOrigins } from "./core-expressions.js";
import {
  callable,
  errorType,
  primitive,
  resourceResult,
  variants,
  type Type,
} from "./core-types.js";
function consumes(name: string, body: Stmt[]): boolean {
  for (const s of body) {
    if (
      (s.kind === "match" || s.kind === "return" || s.kind === "propagate") &&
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
        const t = expression(ctx, s.expr, env, owner);
        bind(ctx, env, s.name, t, s.span);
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
        const t = expression(ctx, s.expr, env, owner),
          vs = variants(ctx.ir, t),
          seen = new Set<string>();
        if (!vs.size && t.kind !== "error")
          add(ctx, "C002", "Match requires a tagged outcome", s.expr.span);
        let all = s.arms.length > 0;
        for (const [index, arm] of s.arms.entries()) {
          if (seen.has(arm.tag))
            add(ctx, "C002", `Duplicate handler ${arm.tag}`, arm.span);
          seen.add(arm.tag);
          if (arm.tag === wildcard) {
            if (index !== s.arms.length - 1)
              add(ctx, "C002", "The wildcard arm must be last", arm.span);
            const rest = [...vs].filter(([v]) => !seen.has(v));
            if (t.kind !== "error" && !rest.length)
              add(
                ctx,
                "C002",
                "Wildcard arm matches no remaining outcome",
                arm.span,
                [],
                "warning",
              );
            for (const [v, payload] of rest)
              if (resourceResult(ctx.ir, payload ?? undefined))
                add(
                  ctx,
                  "T006",
                  `Wildcard arm cannot discard the owned resource in ${v}; give ${v} its own arm`,
                  arm.span,
                );
            for (const [v] of rest) seen.add(v);
          } else if (t.kind !== "error" && !vs.has(arm.tag))
            add(
              ctx,
              "T006",
              `Unknown variant ${arm.tag}`,
              arm.span,
              variantOrigins(ctx, t),
            );
          const local = new Map(env),
            payload = vs.get(arm.tag);
          if (arm.binding) {
            if (t.kind !== "error" && !payload)
              add(ctx, "T006", `Variant ${arm.tag} has no payload`, arm.span);
            bind(ctx, local, arm.binding, payload ?? errorType, arm.span);
          } else if (payload)
            add(
              ctx,
              "T006",
              `Variant ${arm.tag} requires a payload binding`,
              arm.span,
            );
          all = statements(ctx, arm.body, local, owner, arm.bodySpan) && all;
        }
        for (const v of vs.keys())
          if (!seen.has(v))
            add(ctx, "C002", `Unhandled declared outcome ${v}`, s.span);
        if (s.expr.kind === "name") pending.delete(s.expr.name);
        terminated = all && outcomeHandled(vs.keys(), seen);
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
          for (const e of [s.backoff?.base, s.backoff?.cap])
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
        expect(ctx, actual, expected, s.expr.span, [owner.result.span]);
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
