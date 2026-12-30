// SPDX-License-Identifier: MIT
// Statement checking for flow bodies and cancellation handlers.
import { outcomeHandled } from "../shared/judgements.js";
import type { Callable, Decl, Expr, Stmt } from "../language/ast.js";
import {
  assignedNames,
  blocks,
  exprChildren,
  expressions,
  nodeKey,
} from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import {
  add,
  notDeclared,
  bind,
  calledOn,
  expect,
  lapseFloors,
  lookup,
  resolve,
  standsFor,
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
  compatible,
  errorType,
  hasUnknown,
  primitive,
  variants,
  widened,
  type Type,
  type ResourceInScope,
} from "./core-types.js";
import { optionOf } from "./core-maps.js";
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
/** Ends that a Result is known to be an error. */
function mayBeOk(env: Env, name: string): void {
  const local = env.get(name);
  if (local?.errorsOnly) env.set(name, { ...local, errorsOnly: false });
}
/** One word for each local that begins as a list of nothing and is given
 * something later: of what it is belongs where it begins. Of what is not
 * proposed: what it is given and what it is used as can ask for two types. */
function sayUnsaid(ctx: CheckContext, body: readonly Stmt[]): void {
  for (const s of body) {
    if (s.kind !== "let" || !ctx.unsaid.delete(nodeKey(s.span))) continue;
    const isEmpty = s.expr.kind === "list" && !s.expr.items.length;
    add(
      ctx,
      "T001",
      `${s.name} begins as a list of nothing. Write there what it is a list of${isEmpty ? `: let mut ${s.name}: List<…> = [];` : "."}`,
      s.nameSpan ?? s.span,
    );
  }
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
    // A loop's next pass reads what its body assigned: no floor of those
    // locals holds anywhere in it.
    if (s.kind === "while" || s.kind === "for" || s.kind === "retry")
      for (const name of assignedNames(s.body)) {
        lapseFloors(ctx, name);
        mayBeOk(env, name);
      }
    switch (s.kind) {
      case "let": {
        const declared = s.type ? resolve(ctx, s.type, owner) : undefined;
        if (declared?.kind === "channel") channelLocal(ctx, s, declared, owner);
        let t = expression(ctx, s.expr, env, owner, declared);
        if (declared) {
          // A typed let converts any Int or Nat to a ranged type: whether it
          // fits is a checked obligation.
          const narrowing =
            declared.kind === "primitive" &&
            declared.range &&
            t.kind === "primitive" &&
            (t.name === "Int" || t.name === "Nat");
          if (!narrowing) expect(ctx, t, declared, s.expr.span, [s.type!.span]);
          t = declared;
        }
        bind(ctx, env, s.name, t, s.span, s.nameSpan);
        // One that can change may be given another value, outside that range.
        if (!declared && !s.mutable) ctx.seenBefore.set(nodeKey(s.span), t);
        if (s.mutable)
          env.set(s.name, {
            type: declared ?? widened(t),
            span: s.span,
            mutable: true,
          });
        break;
      }
      case "assign": {
        const local = env.get(s.name),
          at = s.nameSpan ?? s.span;
        const t = expression(ctx, s.expr, env, owner, local?.type);
        if (!local)
          notDeclared(
            ctx,
            "Unknown local",
            s.name,
            at,
            // Only one that may be given another value would do.
            [...env].flatMap(([name, one]) => (one.mutable ? name : [])),
          );
        else standsFor(ctx, at, { name: s.name, span: local.span });
        if (local && !local.mutable)
          add(
            ctx,
            "N001",
            `${s.name} is not mutable; declare it with let mut ${s.name} = ...;`,
            at,
            [local.span],
          );
        else if (local) {
          // Begun as a list of nothing, it was not said there of what.
          if (
            hasUnknown(local.type) &&
            !hasUnknown(t) &&
            compatible(local.type, t)
          )
            ctx.unsaid.add(nodeKey(local.span));
          else expect(ctx, t, local.type, s.expr.span, [local.span]);
          env.set(s.name, {
            type: local.type,
            span: local.span,
            mutable: true,
            ...(local.errorsOnly !== undefined && { errorsOnly: false }),
          });
        }
        // Read before it changes (`n = n - 1` under `n > 0`), then no more.
        lapseFloors(ctx, s.name);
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
        bind(
          ctx,
          env,
          s.name,
          t.kind === "result" ? t.ok : errorType,
          s.span,
          s.nameSpan,
        );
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
            s.each.nameSpan,
          );
          if (s.body.length !== 1)
            add(
              ctx,
              "C012",
              "A parallel for runs one call per element, for example call save(j) as r;",
              s.span,
            );
        }
        const blocksUsed = s.body.some((b) => b.kind === "branch");
        if (blocksUsed && s.body.some((b) => b.kind !== "branch"))
          add(
            ctx,
            "C015",
            "When one branch is a branch { ... } block, write every branch as one: branch { call fetch(a); }",
            s.span,
          );
        for (const b of s.body) {
          if (b.kind === "branch" && !s.each) {
            branchBlock(ctx, b, before, owner);
            continue;
          }
          if (b.kind !== "invoke") {
            add(
              ctx,
              "C012",
              "Each branch of a parallel block is one call, for example call fetch(a) as x;, or a branch { ... } block",
              b.span,
            );
            continue;
          }
          if (b.nameSpan) calledOn(ctx, b.name, b.nameSpan, before);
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
            bind(ctx, env, b.binding, t, b.span, b.bindingSpan);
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
        if (s.nameSpan) calledOn(ctx, s.name, s.nameSpan, env);
        const t = invocation(ctx, s.name, s.args, s.span, env, owner, false);
        if (s.binding) {
          bind(ctx, env, s.binding, t, s.span, s.bindingSpan);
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
      case "send":
      case "close": {
        const t = channelUse(ctx, s.channel, s.channelSpan ?? s.span, env);
        if (s.kind === "send") {
          const element = t?.element;
          const v = expression(ctx, s.value, env, owner, element);
          if (element) expect(ctx, v, element, s.value.span);
        }
        break;
      }
      case "recv": {
        // The value, or None once the channel is closed and drained.
        const t = channelUse(ctx, s.channel, s.channelSpan ?? s.span, env);
        bind(
          ctx,
          env,
          s.name,
          t ? optionOf(ctx, t.element) : errorType,
          s.nameSpan ?? s.span,
          s.nameSpan,
        );
        break;
      }
      case "select": {
        // One arm runs: the statement ends as every arm does.
        let all = s.arms.length > 0;
        for (const arm of s.arms) {
          const t = channelUse(
            ctx,
            arm.channel,
            arm.channelSpan ?? arm.span,
            env,
          );
          const local = new Map(env);
          if (arm.op === "recv")
            bind(
              ctx,
              local,
              arm.name,
              t ? optionOf(ctx, t.element) : errorType,
              arm.nameSpan ?? arm.span,
              arm.nameSpan,
            );
          else {
            const v = expression(ctx, arm.value, env, owner, t?.element);
            if (t) expect(ctx, v, t.element, arm.value.span);
          }
          all = statements(ctx, arm.body, local, owner, arm.bodySpan) && all;
        }
        if (!s.arms.length)
          add(ctx, "C015", "A select needs at least one arm", s.span);
        terminated = all;
        break;
      }
      case "branch":
        add(
          ctx,
          "C015",
          "A branch { ... } block belongs directly inside a parallel block",
          s.span,
        );
        break;
      case "for":
        if (
          s.count.kind === "name" &&
          env.get(s.count.name)?.type.kind === "channel"
        ) {
          // `for x in ch`: receives until the channel is closed and drained.
          const t = channelUse(
              ctx,
              s.count.name,
              s.count.nameSpan ?? s.count.span,
              env,
            ),
            { type, span } = env.get(s.count.name)!;
          ctx.ir.info.set(nodeKey(s.count.span), {
            type,
            target: null,
            local: { name: s.count.name, span },
          });
          const local = new Map(env);
          bind(ctx, local, s.name, t?.element ?? errorType, s.span, s.nameSpan);
          statements(ctx, s.body, local, owner, s.bodySpan);
          break;
        }
      // falls through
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
            s.nameSpan,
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
          expected = resolve(ctx, owner.result, owner),
          errorsOnly =
            s.expr.kind === "name"
              ? env.get(s.expr.name)?.errorsOnly
              : undefined;
        if (errorsOnly) ctx.ir.onlyErrors.add(nodeKey(s.expr.span));
        passOn(
          ctx,
          actual,
          expected,
          s.expr.span,
          [owner.result.span],
          errorsOnly,
        );
        if (s.expr.kind === "name") pending.delete(s.expr.name);
        terminated = true;
        break;
      }
      case "own": {
        const d = lookup(ctx, s.resource, s.span, owner, "type", {
          isWanted: ({ kind }) => kind === "resource",
        });
        if (d?.kind === "resource") {
          bind(
            ctx,
            env,
            s.name,
            { kind: "nominal", id: d.id },
            s.span,
            s.nameSpan,
          );
          ctx.ir.info.set(nodeKey(s.span), {
            type: { kind: "nominal", id: d.id },
            target: d.id,
            local: { name: s.name, span: s.span },
          });
        } else if (d)
          add(ctx, "T001", `${s.resource} is not a resource`, s.span, [d.span]);
        break;
      }
      case "move":
      case "transition":
        if (!env.has(s.name))
          notDeclared(ctx, "Unknown resource", s.name, s.span, env.keys());
        else {
          const { type, span } = env.get(s.name)!;
          ctx.ir.info.set(nodeKey(s.span), {
            type,
            target: type.kind === "nominal" ? type.id : null,
            local: standsFor(ctx, s.nameSpan ?? s.span, { name: s.name, span }),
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
          { kind: "undecided", what: s.reason },
        );
        break;
    }
    for (const e of expressions(s)) forgetMatched(e, pending);
    // What a block in it has assigned is another value from here on.
    for (const name of assignedNames([s])) mayBeOk(env, name);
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
    const bindings: ResourceInScope[] = [];
    let total = 0;
    for (const [name, { type, span }] of env) {
      if (
        type.kind === "nominal" &&
        ctx.ir.symbols.get(type.id)?.kind === "resource"
      ) {
        total++;
        if (bindings.length < 100)
          bindings.push({ name, resourceId: type.id, span });
      }
    }
    ctx.ir.blockResources.set(nodeKey(bodySpan), { bindings, total });
  }
  sayUnsaid(ctx, body);
  return terminated;
}

/** A `branch { ... }` of a parallel block: its own statements, run beside
 * the other branches. It reads the locals from before the block and keeps
 * its own; it changes none of the outer ones, which other branches read. */
function branchBlock(
  ctx: CheckContext,
  b: Extract<Stmt, { kind: "branch" }>,
  before: Env,
  owner: Callable,
) {
  for (const name of assignedNames(b.body))
    if (before.has(name))
      add(
        ctx,
        "C015",
        `A branch cannot change ${name}, which the other branches may read at the same time; give the branch its own local, or send the value on a channel`,
        b.span,
      );
  const leaving = (body: readonly Stmt[]): Stmt | undefined => {
    for (const s of body) {
      if (s.kind === "return" || s.kind === "propagate" || s.kind === "try")
        return s;
      if (s.kind !== "parallel")
        for (const inner of blocks(s)) {
          const found = leaving(inner);
          if (found) return found;
        }
    }
    return undefined;
  };
  const nestedBlock = (body: readonly Stmt[]): Stmt | undefined => {
    for (const s of body) {
      if (s.kind === "parallel") return s;
      for (const inner of blocks(s)) {
        const found = nestedBlock(inner);
        if (found) return found;
      }
    }
    return undefined;
  };
  const inner = nestedBlock(b.body);
  if (inner)
    add(
      ctx,
      "C015",
      "A branch block runs no parallel block of its own yet: put its calls in branches of the enclosing block",
      inner.span,
    );
  const exit = leaving(b.body);
  if (exit)
    add(
      ctx,
      "C015",
      "A branch ends at the end of its block while the others run: leave the flow after the parallel block, passing what a branch found on a channel",
      exit.span,
    );
  ctx.branchDepth++;
  try {
    statements(ctx, b.body, new Map(before), owner, b.bodySpan);
  } finally {
    ctx.branchDepth--;
  }
}

/** A channel local: in a flow, never replaced, carrying values only. */
function channelLocal(
  ctx: CheckContext,
  s: Extract<Stmt, { kind: "let" }>,
  t: Extract<Type, { kind: "channel" }>,
  owner: Decl,
) {
  if (owner.kind !== "flow")
    add(ctx, "C015", "Channels belong to flows", s.span);
  if (s.mutable)
    add(ctx, "C015", `A channel is never replaced: let ${s.name}: …`, s.span);
  const element = t.element;
  if (
    element.kind === "nominal" &&
    ctx.ir.symbols.get(element.id)?.kind === "resource"
  )
    add(
      ctx,
      "C015",
      "A channel carries values, not resources: hand a resource over with take",
      s.span,
    );
}

/** The channel a send, close or receive loop names, inside a branch block. */
function channelUse(
  ctx: CheckContext,
  name: string,
  span: Span,
  env: Env,
): Extract<Type, { kind: "channel" }> | undefined {
  const local = env.get(name);
  if (!local) {
    notDeclared(ctx, "Unknown channel", name, span, env.keys());
    return undefined;
  }
  standsFor(ctx, span, { name, span: local.span });
  const t = local.type;
  if (t.kind !== "channel") {
    if (t.kind !== "error") add(ctx, "T002", `${name} is not a channel`, span);
    return undefined;
  }
  if (!ctx.branchDepth)
    add(
      ctx,
      "C015",
      `Channel ${name} is used inside a branch { ... } of a parallel block, where another branch sends or receives`,
      span,
    );
  return t;
}
