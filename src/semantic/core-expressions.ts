// SPDX-License-Identifier: MIT
// Expression and call typing.
import type { Arg, Decl, Expr, Machine } from "../language/ast.js";
import { nodeKey, wildcard } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import {
  add,
  bind,
  containsResource,
  expect,
  hint,
  lookup,
  resolve,
  type CheckContext,
  type Env,
} from "./core-context.js";
import {
  callable,
  compatible,
  errorType,
  primitive,
  resourceResult,
  typeKey,
  variants,
  type Type,
} from "./core-types.js";
export function invocation(
  ctx: CheckContext,
  name: string,
  args: Arg[],
  span: Span,
  env: Env,
  owner: Decl,
  pure: boolean,
): Type {
  const d = lookup(ctx, name, span, owner, pure ? "rule" : "call");
  if (!d || !callable(d)) {
    if (d) add(ctx, "T003", `${name} is not callable`, span, [d.span]);
    for (const a of args) expression(ctx, a.expr, env, owner);
    return errorType;
  }
  ctx.ir.info.set(nodeKey(span), {
    type: resolve(ctx, d.result, d),
    target: d.id,
    local: null,
  });
  if (args.length !== d.params.length)
    add(
      ctx,
      "T004",
      `${name} expects ${d.params.length} arguments, got ${args.length}`,
      span,
      [d.span],
    );
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!,
      p = d.params[i];
    const actual = expression(
      ctx,
      a.expr,
      env,
      owner,
      p ? resolve(ctx, p.type, d) : undefined,
    );
    if (p) {
      expect(ctx, actual, resolve(ctx, p.type, d), a.expr.span, [p.span]);
      if (a.mode === "borrow" && actual.kind === "nominal") {
        const resource = ctx.ir.symbols.get(actual.id);
        if (
          resource?.kind === "resource" &&
          [...(ctx.ir.effects.get(d.id) ?? new Set(d.meta.effects))].some(
            (effect) =>
              effect === "state." + resource.name ||
              effect === "write." + resource.name,
          )
        )
          add(
            ctx,
            "O005",
            "Borrowed resource passed to a mutating operation",
            a.expr.span,
            [p.span],
          );
      }
      if (a.mode !== p.mode)
        add(
          ctx,
          "O001",
          `${name}.${p.name} requires ${p.mode} passing, got ${a.mode}`,
          a.expr.span,
          [p.span],
        );
    }
  }
  if (pure && d.kind !== "rule")
    add(
      ctx,
      "E001",
      `Pure expression calls effectful operation ${name}. In a flow, use call ${ctx.sourcesByFile.get(span.file)?.text.slice(span.start, span.end).slice(0, 160) || name + "(input)"} as result; then use result in the expression.`,
      span,
      [d.span],
    );
  return resolve(ctx, d.result, d);
}
export function variantOrigins(ctx: CheckContext, t: Type | undefined): Span[] {
  if (!t) return [];
  if (t.kind === "result") return variantOrigins(ctx, t.error);
  if (t.kind === "nominal") {
    const d = ctx.ir.symbols.get(t.id);
    return d ? [d.span] : [];
  }
  return [];
}
/**
 * Check the arms of a match statement or expression against the subject's
 * outcomes: duplicates, unknown tags, payload bindings and the last wildcard
 * arm. `each` checks one arm's body in its own scope. Returns the subject's
 * outcomes and those the arms handle.
 */
export function matchArms<A extends ArmShape>(
  ctx: CheckContext,
  t: Type,
  subject: Span,
  arms: readonly A[],
  env: Env,
  each: (arm: A, local: Env, covers: string[]) => void,
): { variants: Map<string, Type | null>; handled: Set<string> } {
  const vs = variants(ctx.ir, t),
    seen = new Set<string>();
  if (!vs.size && t.kind !== "error")
    add(ctx, "C002", "Match requires a tagged outcome", subject);
  for (const [index, arm] of arms.entries()) {
    if (seen.has(arm.tag))
      add(ctx, "C002", `Duplicate handler ${arm.tag}`, arm.span);
    seen.add(arm.tag);
    let covers = [arm.tag];
    if (arm.tag === wildcard) {
      if (index !== arms.length - 1)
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
      covers = rest.map(([v]) => v);
      for (const v of covers) seen.add(v);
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
    each(arm, local, covers);
  }
  return { variants: vs, handled: seen };
}
interface ArmShape {
  tag: string;
  binding: string | null;
  span: Span;
}
/**
 * Check that `actual` may leave a flow whose result is `expected`: the same
 * success type (unless the value is known to be an error) and every error
 * outcome present in the flow's error union with a compatible payload.
 */
export function passOn(
  ctx: CheckContext,
  actual: Type,
  expected: Type,
  span: Span,
  related: Span[],
  errorsOnly = false,
): void {
  if (actual.kind !== "result" || expected.kind !== "result") {
    expect(ctx, actual, expected, span, related);
    return;
  }
  if (!errorsOnly) expect(ctx, actual.ok, expected.ok, span, related);
  const into = variants(ctx.ir, expected.error);
  for (const [tag, payload] of variants(ctx.ir, actual.error)) {
    if (!into.has(tag))
      add(
        ctx,
        "T002",
        `Error ${tag} is not an outcome of the flow's result`,
        span,
        [...related, ...variantOrigins(ctx, expected.error)],
      );
    else {
      const target = into.get(tag) ?? null;
      if (
        (payload === null) !== (target === null) ||
        (payload && target && !compatible(payload, target))
      )
        add(
          ctx,
          "T002",
          `Error ${tag} carries a different payload in the flow's result`,
          span,
          [...related, ...variantOrigins(ctx, expected.error)],
        );
    }
  }
}
/** The type both branch values fit, or an error type after reporting T002. */
function branchType(ctx: CheckContext, types: Type[], span: Span): Type {
  let joined: Type = errorType;
  for (const t of types)
    if (joined.kind === "error" || compatible(joined, t)) joined = t;
    else if (!compatible(t, joined)) {
      add(ctx, "T002", "Branches have incompatible types", span);
      return errorType;
    }
  return joined;
}
export function expression(
  ctx: CheckContext,
  e: Expr,
  env: Env,
  owner: Decl,
  expected?: Type,
): Type {
  let t: Type = errorType,
    target: string | null = null,
    local: string | null = null;
  switch (e.kind) {
    case "literal":
      t =
        e.value === null
          ? primitive("Unit")
          : primitive(
              typeof e.value === "boolean"
                ? "Bool"
                : typeof e.value === "string"
                  ? "String"
                  : e.value >= 0n
                    ? "Nat"
                    : "Int",
            );
      break;
    case "unknown":
      ctx.ir.holes.add(owner.id);
      add(ctx, "U001", `Unknown decision: ${e.reason}`, e.span, [], "warning");
      break;
    case "name": {
      const v = env.get(e.name);
      if (v) {
        t = v.type;
        local = e.name;
      } else {
        const vs = expected
          ? variants(ctx.ir, expected)
          : new Map<string, Type | null>();
        if (vs.has(e.name) && vs.get(e.name) === null) t = expected!;
        else
          add(
            ctx,
            "N002",
            `Unknown value or variant ${e.name}${hint(ctx, e.name, [...env.keys(), ...vs.keys()])}`,
            e.span,
            variantOrigins(ctx, expected),
          );
      }
      break;
    }
    case "field": {
      // `M.s`: another machine's state, read by a composed machine.
      if (
        owner.kind === "machine" &&
        e.base.kind === "name" &&
        !env.has(e.base.name)
      ) {
        const other = machineState(ctx, owner, e.base.name, e.name, e.span);
        if (other) {
          t = other.type;
          target = other.machine.id;
        }
        break;
      }
      const b = expression(ctx, e.base, env, owner);
      if (b.kind === "list" && e.name === "count") t = primitive("Nat");
      else if (b.kind === "nominal") {
        const d = ctx.ir.symbols.get(b.id);
        const f =
          d?.kind === "type"
            ? d.fields?.find((f) => f.name === e.name)
            : undefined;
        if (f) t = resolve(ctx, f.type, d!);
        else
          add(
            ctx,
            "T005",
            `Unknown field ${e.name} on ${typeKey(b)}`,
            e.span,
            d ? [d.span] : [],
          );
      } else if (b.kind !== "error")
        add(ctx, "T005", `Field ${e.name} on non-record ${typeKey(b)}`, e.span);
      break;
    }
    case "index": {
      // Indexed machine state only: `busy[w]` with a Nat index.
      const b = expression(ctx, e.base, env, owner);
      expect(
        ctx,
        expression(ctx, e.index, env, owner),
        primitive("Nat"),
        e.index.span,
      );
      if (
        owner.kind !== "machine" ||
        (e.base.kind !== "name" && e.base.kind !== "field")
      )
        add(
          ctx,
          "T005",
          "Indexing applies to indexed machine state, for example busy[w]",
          e.span,
        );
      else if (b.kind === "list") t = b.element;
      else if (b.kind !== "error")
        add(ctx, "T005", "Only indexed state is indexed", e.span);
      break;
    }
    case "quantifier": {
      // Machine-only; the binder size is checked with the machine.
      const inner: Env = new Map(env);
      inner.set(e.binder.name, {
        type: primitive("Nat"),
        span: e.binder.span,
      });
      if (env.has(e.binder.name))
        add(ctx, "N001", `Duplicate local ${e.binder.name}`, e.binder.span);
      expect(
        ctx,
        expression(ctx, e.body, inner, owner),
        primitive("Bool"),
        e.body.span,
      );
      if (owner.kind !== "machine")
        add(
          ctx,
          "T005",
          `${e.op}(...) applies to machine guards and invariants`,
          e.span,
        );
      t = primitive("Bool");
      break;
    }
    case "call": {
      const vs = expected
        ? variants(ctx.ir, expected)
        : new Map<string, Type | null>();
      if (vs.has(e.name)) {
        const payload = vs.get(e.name);
        if (e.args.length !== (payload ? 1 : 0))
          add(
            ctx,
            "T004",
            `Variant ${e.name} expects ${payload ? 1 : 0} payloads`,
            e.span,
          );
        for (const a of e.args) {
          const at = expression(ctx, a.expr, env, owner, payload ?? undefined);
          if (payload) expect(ctx, at, payload, a.expr.span);
        }
        t = expected!;
      } else {
        t = invocation(ctx, e.name, e.args, e.span, env, owner, true);
        target = ctx.ir.info.get(nodeKey(e.span))?.target ?? null;
      }
      break;
    }
    case "record": {
      const d = lookup(ctx, e.name, e.span, owner);
      if (d?.kind !== "type" || d.fields === null) {
        if (d)
          add(ctx, "T005", `${e.name} is not a record type`, e.span, [d.span]);
        break;
      }
      t = { kind: "nominal", id: d.id };
      const seen = new Set<string>();
      for (const f of e.fields) {
        if (seen.has(f.name))
          add(ctx, "N001", `Duplicate field ${f.name}`, f.value.span);
        seen.add(f.name);
        const declared = d.fields.find((x) => x.name === f.name);
        if (!declared)
          add(ctx, "T005", `Unknown field ${f.name}`, f.value.span, [d.span]);
        const a = expression(
          ctx,
          f.value,
          env,
          owner,
          declared ? resolve(ctx, declared.type, d) : undefined,
        );
        if (declared)
          expect(ctx, a, resolve(ctx, declared.type, d), f.value.span, [
            declared.span,
          ]);
      }
      for (const f of d.fields)
        if (!seen.has(f.name))
          add(ctx, "T005", `Missing field ${f.name}`, e.span, [f.span]);
      break;
    }
    case "list": {
      const wanted = expected?.kind === "list" ? expected.element : undefined;
      let element = wanted ?? errorType;
      for (const item of e.items) {
        const it = expression(ctx, item, env, owner, wanted);
        if (element.kind === "error") element = it;
        else expect(ctx, it, element, item.span);
      }
      t = { kind: "list", element };
      break;
    }
    case "unary": {
      const a = expression(ctx, e.expr, env, owner);
      expect(ctx, a, primitive(e.op === "!" ? "Bool" : "Int"), e.expr.span);
      t = primitive(e.op === "!" ? "Bool" : "Int");
      break;
    }
    case "if": {
      expect(
        ctx,
        expression(ctx, e.test, env, owner),
        primitive("Bool"),
        e.test.span,
      );
      t = branchType(
        ctx,
        [
          expression(ctx, e.yes, env, owner, expected),
          expression(ctx, e.no, env, owner, expected),
        ],
        e.span,
      );
      break;
    }
    case "match": {
      const values: Type[] = [],
        { variants: vs, handled } = matchArms(
          ctx,
          expression(ctx, e.expr, env, owner),
          e.expr.span,
          e.arms,
          env,
          (arm, local) =>
            values.push(expression(ctx, arm.value, local, owner, expected)),
        );
      for (const [v, payload] of vs) {
        if (!handled.has(v))
          add(ctx, "C002", `Unhandled declared outcome ${v}`, e.span);
        if (resourceResult(ctx.ir, payload ?? undefined))
          add(
            ctx,
            "O007",
            `A match expression cannot take the owned resource in ${v}; use a match statement`,
            e.expr.span,
          );
      }
      t = branchType(ctx, values, e.span);
      break;
    }
    case "binary": {
      const bool = ["&&", "||"].includes(e.op),
        cmp = ["==", "!=", "<", "<=", ">", ">="].includes(e.op);
      const a = expression(ctx, e.left, env, owner),
        b = expression(ctx, e.right, env, owner);
      if (bool) {
        expect(ctx, a, primitive("Bool"), e.left.span);
        expect(ctx, b, primitive("Bool"), e.right.span);
      } else if (["==", "!="].includes(e.op)) {
        if (!compatible(a, b) && !compatible(b, a))
          add(ctx, "T002", "Incompatible equality operands", e.span);
      } else {
        expect(ctx, a, primitive("Int"), e.left.span);
        expect(ctx, b, primitive("Int"), e.right.span);
      }
      t =
        bool || cmp
          ? primitive("Bool")
          : primitive(
              e.op === "-"
                ? "Int"
                : a.kind === "primitive" &&
                    a.name === "Nat" &&
                    b.kind === "primitive" &&
                    b.name === "Nat"
                  ? "Nat"
                  : "Int",
            );
      if (!bool && !cmp) {
        const origin =
          e.op === "-"
            ? typeKey(a) === "Nat"
              ? "nat"
              : "int"
            : (ctx.subtractions.get(e.left.span) ??
              ctx.subtractions.get(e.right.span));
        if (origin) ctx.subtractions.set(e.span, origin);
      }
      break;
    }
  }
  if ((e.kind === "if" || e.kind === "match") && resourceResult(ctx.ir, t))
    add(
      ctx,
      "O007",
      "A conditional expression cannot choose an owned resource; use an if or match statement",
      e.span,
    );
  else if (containsResource(ctx, t) && !resourceResult(ctx.ir, t))
    add(
      ctx,
      "O007",
      "Resource-containing values require unsupported owned-container semantics",
      e.span,
    );
  let suggestions: string[] | undefined,
    suggestionsComplete: boolean | undefined;
  if (e.kind === "unknown" && expected && expected.kind !== "error") {
    suggestions = [];
    let scanned = 0;
    for (const [name, candidate] of env) {
      scanned++;
      if (
        candidate.type.kind !== "error" &&
        compatible(candidate.type, expected)
      )
        suggestions.push(name);
      if (scanned >= 256 || suggestions.length >= 20) break;
    }
    suggestionsComplete = scanned === env.size;
    ctx.ir.measurements.inputSuggestionVisits =
      (ctx.ir.measurements.inputSuggestionVisits ?? 0) + scanned;
  }
  ctx.ir.info.set(nodeKey(e.span), {
    type: t,
    target,
    local,
    ...(suggestions
      ? { suggestions, suggestionsComplete: suggestionsComplete! }
      : {}),
  });
  return t;
}
/** State (or a fixed parameter) `name` of machine `machineName`, as seen
 * from a composed machine; records the composition edge. */
export function machineState(
  ctx: CheckContext,
  owner: Decl,
  machineName: string,
  name: string,
  span: Span,
):
  | { machine: Machine; state: Machine["states"][number] | null; type: Type }
  | undefined {
  const machine = lookup(ctx, machineName, span, owner, "assumption");
  if (machine?.kind !== "machine") {
    if (machine)
      add(ctx, "T005", `${machineName} is not a machine`, span, [machine.span]);
    return undefined;
  }
  const state = machine.states.find((s) => s.name === name);
  if (state) {
    const element = resolve(ctx, state.type, machine);
    return {
      machine,
      state,
      type: state.size ? { kind: "list", element } : element,
    };
  }
  if (machine.params?.some((p) => p.name === name))
    return { machine, state: null, type: primitive("Nat") };
  add(ctx, "T005", `Machine ${machineName} has no state ${name}`, span, [
    machine.span,
  ]);
  return undefined;
}
