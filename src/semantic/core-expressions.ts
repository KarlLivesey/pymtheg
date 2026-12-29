// SPDX-License-Identifier: MIT
// Expression and call typing.
import type { Arg, Decl, Expr, Machine } from "../language/ast.js";
import { nodeKey, wildcard } from "../language/ast.js";
import { finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import {
  add,
  bind,
  calledOn,
  containsResource,
  expect,
  differenceKey,
  withFloors,
  floorKey,
  notDeclared,
  lookup,
  resolve,
  standsFor,
  type CheckContext,
  type Env,
} from "./core-context.js";
import {
  bindParams,
  callable,
  compatible,
  errorType,
  hasParam,
  memberType,
  primitive,
  resourceCollection,
  resourceResult,
  substitute,
  typeKey,
  typeName,
  variants,
  type Place,
  type Type,
} from "./core-types.js";
import { holdsInterface, interfaceMember } from "./core-interfaces.js";
import { mapCall, methodReceiver } from "./core-maps.js";
import { setCall } from "./core-sets.js";
import { stringCall } from "./core-strings.js";
/** `recv.m(...)` with a local receiver: an interface-typed receiver dispatches
 * to the interface's member m, whose contract holds for every
 * implementation; a receiver of an implementing type calls `Type.m`
 * directly. Undefined when the name is not a method call; null when the
 * receiver has no such operation (reported). */
/** The range of a ranged Int or Nat alias's value, if `t` is one. */
const rangeOf = (t: Type) => (t.kind === "primitive" ? t.range : undefined);
function methodTarget(
  ctx: CheckContext,
  name: string,
  span: Span,
  env: Env,
  owner: Decl,
): Decl | null | undefined {
  const dot = name.indexOf(".");
  const receiver = dot > 0 ? env.get(name.slice(0, dot)) : undefined;
  if (!receiver) return undefined;
  const method = name.slice(dot + 1),
    t = receiver.type;
  if (t.kind === "error") return null;
  const decl = t.kind === "nominal" ? ctx.ir.symbols.get(t.id) : undefined;
  const member = interfaceMember(decl, method);
  if (member) {
    ctx.ir.edges.push({ from: owner.id, to: member.id, kind: "call" });
    return member;
  }
  const direct =
    decl?.kind === "type"
      ? lookup(ctx, `${decl.name}.${method}`, span, owner, "call", {
          isQuiet: true,
        })
      : undefined;
  if (direct) return direct;
  add(
    ctx,
    "T003",
    `${name.slice(0, dot)} has no operation ${method}${decl ? ` (${decl.name})` : ""}`,
    span,
    decl ? [decl.span] : [],
  );
  return null;
}
export function invocation(
  ctx: CheckContext,
  name: string,
  args: Arg[],
  span: Span,
  env: Env,
  owner: Decl,
  pure: boolean,
): Type {
  const method = methodTarget(ctx, name, span, env, owner),
    on = name.slice(0, name.indexOf("."));
  const d =
    method === undefined
      ? lookup(ctx, name, span, owner, pure ? "rule" : "call")
      : (method ?? undefined);
  if (!d || !callable(d)) {
    if (d) add(ctx, "T003", `${name} is not callable`, span, [d.span]);
    for (const a of args) expression(ctx, a.expr, env, owner);
    return errorType;
  }
  ctx.ir.info.set(nodeKey(span), {
    type: resolve(ctx, d.result, d),
    target: d.id,
    // What it is made on, where that is no type.
    local: method ? { name: on, span: env.get(on)!.span } : null,
  });
  if (args.length !== d.params.length)
    add(
      ctx,
      "T004",
      `${name} expects ${d.params.length} arguments, got ${args.length}`,
      span,
      [d.span],
    );
  // A generic operation's type arguments come from its arguments, in order.
  const typeParams = d.typeParams ?? [],
    inferred = new Map<string, Type>();
  const instance = (t: Type) =>
    typeParams.length
      ? substitute(
          t,
          d.id,
          typeParams,
          typeParams.map(
            (p): Type =>
              inferred.get(p) ?? { kind: "param", name: p, owner: d.id },
          ),
        )
      : t;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!,
      p = d.params[i];
    const declared = p ? resolve(ctx, p.type, d) : undefined;
    const want = declared && instance(declared);
    const actual = expression(
      ctx,
      a.expr,
      env,
      owner,
      want && !hasParam(want) ? want : undefined,
    );
    if (declared) bindParams(declared, actual, d.id, inferred);
    const wanted = declared && instance(declared);
    if (p) {
      if (wanted && !hasParam(wanted))
        expect(ctx, actual, wanted, a.expr.span, [p.span]);
      // The resource a borrowed argument lends: itself or a list's elements.
      const lent = (t: Type) =>
        t.kind === "nominal"
          ? ctx.ir.symbols.get(t.id)
          : (resourceCollection(ctx.ir, t) ?? undefined);
      if (a.mode === "borrow") {
        const resource = lent(actual);
        // A state effect on R is attributed to a parameter of R passed by
        // take or borrow mut; only without one does it mutate a read borrow.
        if (
          resource?.kind === "resource" &&
          !d.params.some(
            (q) =>
              (q.mode === "take" || q.mode === "borrow mut") &&
              lent(resolve(ctx, q.type, d)) === resource,
          ) &&
          [...(ctx.ir.effects.get(d.id) ?? new Set(d.meta.effects))].some(
            (effect) =>
              effect === "state." + resource.name ||
              effect === "write." + resource.name,
          )
        )
          add(
            ctx,
            "O005",
            "Borrowed resource passed to a mutating operation; use borrow mut",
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
  const open = typeParams.filter((p) => !inferred.has(p));
  if (open.length)
    add(
      ctx,
      "T001",
      `Cannot infer type argument ${open.join(", ")} of ${name} from its arguments; each type parameter must appear in a parameter type`,
      span,
      [d.span],
    );
  // Ownership is tracked only for resources the signature names.
  for (const [p, t] of inferred)
    if (containsResource(ctx, t))
      add(
        ctx,
        "T001",
        `Type argument ${p} of ${name} would hold a resource; pass resources through parameters that name the resource type`,
        span,
        [d.span],
      );
  const result = instance(resolve(ctx, d.result, d));
  if (typeParams.length)
    ctx.ir.info.set(nodeKey(span), {
      type: hasParam(result) ? errorType : result,
      target: d.id,
      local: null,
    });
  if (pure && d.kind !== "rule") {
    const written = ctx.sourcesByFile
      .get(span.file)
      ?.text.slice(span.start, span.end);
    const isStep =
      owner.kind === "flow" &&
      !owner.meta.clauses?.some(
        (c) => c.span.start <= span.start && span.end <= c.span.end,
      );
    ctx.ir.diagnostics.push(
      finding(
        "E001",
        `Only rules can be called inside an expression; ${name} is ${d.kind === "flow" ? "a flow" : "an operation"}. In a flow, use call ${written?.slice(0, 160) || name + "(input)"} as result; then use result in the expression.`,
        span,
        "error",
        [d.span],
        [],
        {
          kind: "not-in-expression",
          name,
          isFlow: d.kind === "flow",
          ...(owner.kind === "rule" && { rule: owner.name }),
          ...(isStep && written && written.length <= 160 && { step: written }),
        },
      ),
    );
  }
  return hasParam(result) ? errorType : result;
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
      bind(
        ctx,
        local,
        arm.binding,
        payload ?? errorType,
        arm.span,
        arm.bindingSpan,
      );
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
  bindingSpan?: Span;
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
/** The type both branch values fit, or an error type after reporting T002.
 * `at` are the branch values' spans, so a literal branch fits a ranged one. */
function branchType(
  ctx: CheckContext,
  types: Type[],
  span: Span,
  at: Span[],
): Type {
  let joined: Type = errorType;
  for (const t of types)
    if (joined.kind === "error" || compatible(joined, t)) joined = t;
    else if (!compatible(t, joined)) {
      add(ctx, "T002", "Branches have incompatible types", span);
      return errorType;
    }
  const ranged = types.flatMap((t) => rangeOf(t) ?? []);
  if (joined.kind !== "primitive" || !ranged.length) return joined;
  // The range holding every other branch's range, and every literal branch.
  const widest = types.find((t) => {
    const r = rangeOf(t);
    return r && ranged.every((o) => o.min >= r.min && o.max <= r.max);
  });
  if (!widest) {
    add(ctx, "T002", "Branches have different ranges", span);
    return errorType;
  }
  const r = rangeOf(widest)!;
  const fits = types.every((t, i) => {
    if (rangeOf(t)) return true;
    const literal = ctx.literals.get(nodeKey(at[i]!));
    return literal !== undefined && literal >= r.min && literal <= r.max;
  });
  // A branch the range may not hold leaves the value unranged.
  return fits
    ? widest
    : primitive(
        types.some((t) => t.kind === "primitive" && t.name === "Int")
          ? "Int"
          : joined.name,
      );
}
/** `channel(4)` for a local stated as `Channel<T>`: a bounded queue whose
 * capacity is a positive whole number, so every state of it is explored. */
function channelValue(
  ctx: CheckContext,
  e: Extract<Expr, { kind: "call" }>,
  env: Env,
  owner: Decl,
  expected: Type | undefined,
): Type {
  const capacity = e.args[0];
  if (
    e.args.length !== 1 ||
    capacity!.mode !== "value" ||
    capacity!.expr.kind !== "literal" ||
    typeof capacity!.expr.value !== "bigint" ||
    capacity!.expr.value < 1n
  )
    add(
      ctx,
      "C015",
      "A channel's capacity is a positive whole number, for example channel(4)",
      e.span,
    );
  else expression(ctx, capacity!.expr, env, owner, primitive("Nat"));
  if (expected?.kind === "channel") return expected;
  add(
    ctx,
    "C015",
    "State the channel's element type: let ch: Channel<T> = channel(4);",
    e.span,
  );
  return errorType;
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
    local: Place | null = null;
  switch (e.kind) {
    case "literal":
      if (typeof e.value === "bigint" && !e.duration)
        ctx.literals.set(nodeKey(e.span), e.value);
      if (e.duration) {
        t = primitive("Duration");
        break;
      }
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
      add(ctx, "U001", `Unknown decision: ${e.reason}`, e.span, [], "warning", {
        kind: "undecided",
        what: e.reason,
      });
      break;
    case "name": {
      const v = env.get(e.name);
      if (v) {
        t = v.type;
        local = standsFor(ctx, e.nameSpan ?? e.span, {
          name: e.name,
          span: v.span,
        });
        if (t.kind === "channel")
          add(
            ctx,
            "C015",
            `Channel ${e.name} is used only by send ${e.name}(v);, close ${e.name}; and for x in ${e.name} { ... } inside a branch block`,
            e.span,
          );
      } else {
        const vs = expected
          ? variants(ctx.ir, expected)
          : new Map<string, Type | null>();
        const held = vs.get(e.name);
        if (held === null) t = expected!;
        else if (held) {
          t = expected!;
          add(
            ctx,
            "N002",
            `Variant ${e.name} needs a value of ${typeName(held)}`,
            e.span,
            variantOrigins(ctx, expected),
            "error",
            {
              kind: "needs-value",
              name: e.name,
              ...(held.kind !== "error" && { type: typeName(held) }),
            },
          );
        } else
          notDeclared(
            ctx,
            "Unknown value or variant",
            e.name,
            e.span,
            [...env.keys(), ...vs.keys()],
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
      else if ((b.kind === "map" || b.kind === "set") && e.name === "size")
        t = primitive("Nat");
      // A String's length in Unicode code points.
      else if (typeKey(b) === "String" && e.name === "length")
        t = primitive("Nat");
      else if (b.kind === "nominal") {
        const d = ctx.ir.symbols.get(b.id);
        const f =
          d?.kind === "type"
            ? d.fields?.find((f) => f.name === e.name)
            : undefined;
        if (f) {
          resolve(ctx, f.type, d!);
          t = memberType(ctx.ir, b, f.type);
        } else
          add(
            ctx,
            "T005",
            `Unknown field ${e.name} on ${typeKey(b)}`,
            e.span,
            d ? [d.span] : [],
          );
      } else if (b.kind === "result" && e.name === "count")
        add(
          ctx,
          "T005",
          "A Result has no count; size its Ok payload with a match, for example ensures match result { Ok(items) => items.count <= 10, _ => true }",
          e.span,
        );
      else if (b.kind !== "error")
        add(ctx, "T005", `Field ${e.name} on non-record ${typeKey(b)}`, e.span);
      break;
    }
    case "index": {
      // A list element by a Nat position (in a machine, indexed state such
      // as `busy[w]`). Out-of-range positions are checked with the contracts.
      const b = expression(ctx, e.base, env, owner);
      expect(
        ctx,
        expression(ctx, e.index, env, owner),
        primitive("Nat"),
        e.index.span,
      );
      if (
        owner.kind === "machine" &&
        e.base.kind !== "name" &&
        e.base.kind !== "field"
      )
        add(
          ctx,
          "T005",
          "Indexing applies to indexed machine state, for example busy[w]",
          e.span,
        );
      else if (b.kind === "list") t = b.element;
      else if (b.kind !== "error")
        add(
          ctx,
          "T005",
          owner.kind === "machine"
            ? "Only indexed state is indexed"
            : `Indexing needs a List, not ${typeKey(b)}`,
          e.span,
        );
      break;
    }
    case "slice": {
      // `xs[a..b]`: a List of the same element type.
      const b = expression(ctx, e.base, env, owner);
      for (const bound of [e.from, e.to])
        if (bound)
          expect(
            ctx,
            expression(ctx, bound, env, owner),
            primitive("Nat"),
            bound.span,
          );
      // A machine slices only List state, to drop its first element.
      if (
        owner.kind === "machine" &&
        !(
          e.base.kind === "name" &&
          owner.states.some(
            (s) => s.length && s.name === (e.base as { name: string }).name,
          )
        )
      )
        add(ctx, "T005", "Machines cannot slice their state", e.span);
      else if (b.kind === "list") t = b;
      else if (b.kind !== "error")
        add(ctx, "T005", `Slicing needs a List, not ${typeKey(b)}`, e.span);
      break;
    }
    case "quantifier": {
      // In a machine the binder ranges over an index (its size is checked
      // with the machine). Elsewhere it ranges over a list's elements or the
      // indices below a Nat.
      let binder = primitive("Nat");
      if (owner.kind !== "machine") {
        const size = expression(ctx, e.binder.size, env, owner);
        if (size.kind === "list") binder = size.element;
        else expect(ctx, size, primitive("Nat"), e.binder.size.span);
      }
      const inner: Env = new Map(env);
      if (env.has(e.binder.name))
        add(ctx, "N001", `Duplicate local ${e.binder.name}`, e.binder.span);
      inner.delete(e.binder.name);
      bind(ctx, inner, e.binder.name, binder, e.binder.span, e.binder.nameSpan);
      expect(
        ctx,
        expression(ctx, e.body, inner, owner),
        primitive("Bool"),
        e.body.span,
      );
      t = primitive("Bool");
      break;
    }
    case "call": {
      if (owner.kind === "machine" && (e.name === "min" || e.name === "max")) {
        t = machineExtreme(ctx, e, env, owner);
        break;
      }
      const typer = (x: Expr, scope: Env, want?: Type) =>
        expression(ctx, x, scope, owner, want);
      if (!e.receiver) calledOn(ctx, e.name, e.nameSpan ?? e.span, env);
      const on = methodReceiver(e, env, typer);
      const viaMap =
        mapCall(ctx, e, env, owner, expected, typer, on) ??
        setCall(ctx, e, env, owner, expected, typer, on) ??
        stringCall(ctx, e, env, owner, typer, on);
      if (viaMap) {
        t = viaMap;
        target = ctx.ir.info.get(nodeKey(e.span))?.target ?? null;
        break;
      }
      if (e.name === "channel" && !ctx.visible.get(e.span.file)?.has(e.name)) {
        t = channelValue(ctx, e, env, owner, expected);
        break;
      }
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
      const d = lookup(ctx, e.name, e.span, owner, "type", {
        isWanted: (one) => one.kind === "type" && one.fields !== null,
      });
      if (d?.kind !== "type" || d.fields === null) {
        if (d)
          add(ctx, "T005", `${e.name} is not a record type`, e.span, [d.span]);
        break;
      }
      // A generic record takes its type arguments from the expected type,
      // or its `..base`, or else from its field values in source order.
      const params = d.typeParams ?? [];
      const record =
        expected?.kind === "nominal" && expected.id === d.id
          ? expected
          : undefined;
      const base = e.base
        ? expression(ctx, e.base, env, owner, record)
        : undefined;
      if (e.base && owner.kind === "machine")
        add(
          ctx,
          "T005",
          "A machine sets every field of a record; ..base is for flows and rules",
          e.base.span,
        );
      const given =
        record?.args ??
        (base?.kind === "nominal" && base.id === d.id ? base.args : undefined);
      const inferred = new Map<string, Type>();
      const known = () =>
        given ??
        params.map(
          (p): Type =>
            inferred.get(p) ?? { kind: "param", name: p, owner: d.id },
        );
      const seen = new Set<string>();
      for (const f of e.fields) {
        if (seen.has(f.name))
          add(ctx, "N001", `Duplicate field ${f.name}`, f.value.span);
        seen.add(f.name);
        const declared = d.fields.find((x) => x.name === f.name);
        if (!declared)
          add(ctx, "T005", `Unknown field ${f.name}`, f.value.span, [d.span]);
        const raw = declared ? resolve(ctx, declared.type, d) : undefined;
        const want = raw && substitute(raw, d.id, params, known());
        const a = expression(
          ctx,
          f.value,
          env,
          owner,
          want && !hasParam(want) ? want : undefined,
        );
        if (raw) bindParams(raw, a, d.id, inferred);
        const wanted = raw && substitute(raw, d.id, params, known());
        // An uninferred parameter is reported once, below.
        if (declared && wanted && !hasParam(wanted))
          expect(ctx, a, wanted, f.value.span, [declared.span]);
      }
      const args = known();
      const open = params.filter((_, i) => hasParam(args[i]!));
      if (open.length)
        add(
          ctx,
          "T001",
          `Cannot infer type argument ${open.join(", ")} of ${d.name} from these fields; give a field value of that type, or pass the record where a ${d.name}<...> is expected`,
          e.span,
          [d.span],
        );
      t = params.length
        ? {
            kind: "nominal",
            id: d.id,
            args: args.map((a) => (hasParam(a) ? errorType : a)),
          }
        : { kind: "nominal", id: d.id };
      // `..base` supplies every field the literal does not set.
      if (e.base && base) expect(ctx, base, t, e.base.span, [d.span]);
      else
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
      if (
        e.op === "-" &&
        e.expr.kind === "literal" &&
        typeof e.expr.value === "bigint"
      )
        ctx.literals.set(nodeKey(e.span), -e.expr.value);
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
          withFloors(ctx, [e.test], () =>
            expression(ctx, e.yes, env, owner, expected),
          ),
          expression(ctx, e.no, env, owner, expected),
        ],
        e.span,
        [e.yes.span, e.no.span],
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
      t = branchType(
        ctx,
        values,
        e.span,
        e.arms.map((arm) => arm.value.span),
      );
      break;
    }
    case "binary": {
      const bool = ["&&", "||"].includes(e.op),
        cmp = ["==", "!=", "<", "<=", ">", ">="].includes(e.op);
      // `phase == Held`, `m.get(k) == Some(v)`, `opt != None`: a variant
      // that names no local or declaration takes the other side's type.
      const variantName = (x: Expr) =>
        ["==", "!="].includes(e.op) &&
        ((x.kind === "name" && !env.has(x.name)) ||
          (x.kind === "call" &&
            !x.name.includes(".") &&
            !ctx.visible.get(x.span.file)?.has(x.name)));
      // `Blue in colors`: the variant takes the list's element type.
      const variantIn =
        e.op === "in" && e.left.kind === "name" && !env.has(e.left.name);
      let a: Type, b: Type;
      if (variantIn) {
        b = expression(ctx, e.right, env, owner);
        a = expression(
          ctx,
          e.left,
          env,
          owner,
          b.kind === "list" ? b.element : undefined,
        );
      } else if (variantName(e.left) && !variantName(e.right)) {
        b = expression(ctx, e.right, env, owner);
        a = expression(ctx, e.left, env, owner, b);
      } else {
        a = expression(ctx, e.left, env, owner);
        b = expression(
          ctx,
          e.right,
          env,
          owner,
          // A joined list's right side (`out + []`) takes the left's type.
          variantName(e.right) || (e.op === "+" && a.kind === "list")
            ? a
            : undefined,
        );
      }
      // Lists join with `+`: the left's elements, then the right's.
      if (e.op === "+" && a.kind === "list" && b.kind === "list") {
        if (containsResource(ctx, a) || containsResource(ctx, b))
          add(
            ctx,
            "O007",
            "Lists that hold owned resources cannot be joined; settle each resource in a loop",
            e.span,
          );
        if (compatible(a, b)) t = b;
        else if (compatible(b, a)) t = a;
        else {
          add(ctx, "T002", "Joined lists have different element types", e.span);
          t = errorType;
        }
        break;
      }
      // Strings join with `+` and order by code point.
      const text =
        typeKey(a) === "String" &&
        typeKey(b) === "String" &&
        ["+", "<", "<=", ">", ">="].includes(e.op);
      if (text) {
        t = primitive(e.op === "+" ? "String" : "Bool");
        break;
      }
      if (typeKey(a) === "Duration" || typeKey(b) === "Duration") {
        t = durationOperation(ctx, e, a, b);
        break;
      }
      // Shifts multiply or floor-divide a Nat by a power of two.
      if (e.op === "<<" || e.op === ">>") {
        expect(ctx, a, primitive("Nat"), e.left.span);
        expect(ctx, b, primitive("Nat"), e.right.span);
        const ranged = rangeOf(a) ?? rangeOf(b);
        if (ranged)
          add(
            ctx,
            "T002",
            `${ranged.name} values are not shifted; convert with a typed let, for example let n: Nat = x;`,
            e.span,
          );
        t = primitive("Nat");
        break;
      }
      if (e.op === "in") {
        if (b.kind === "list") expect(ctx, a, b.element, e.left.span);
        else if (b.kind !== "error")
          add(ctx, "T002", "in needs a List on its right", e.right.span);
        t = primitive("Bool");
        break;
      }
      if (bool) {
        expect(ctx, a, primitive("Bool"), e.left.span);
        expect(ctx, b, primitive("Bool"), e.right.span);
      } else if (["==", "!="].includes(e.op)) {
        if (!compatible(a, b) && !compatible(b, a))
          add(ctx, "T002", "Incompatible equality operands", e.span);
        // An interface value is any implementation: there is no equality
        // that every target and the behaviour checks share.
        else if (holdsInterface(ctx.ir, a) || holdsInterface(ctx.ir, b))
          add(
            ctx,
            "T002",
            "Values that are or hold an interface cannot be compared",
            e.span,
          );
      } else {
        expect(ctx, a, primitive("Int"), e.left.span);
        expect(ctx, b, primitive("Int"), e.right.span);
      }
      // `n - 2` stays Nat where the enclosing conditions bound n by at
      // least 2, and `n - k` where they give `n >= k`.
      const literal =
        e.right.kind === "literal" && typeof e.right.value === "bigint"
          ? e.right.value
          : null;
      const guarded =
        literal !== null ? floorKey(e.left) : differenceKey(e.left, e.right);
      // A Nat is at least 0; a difference has no floor until a condition
      // gives one.
      const floor =
        guarded === undefined
          ? undefined
          : (ctx.floors.get(guarded) ?? (literal !== null ? 0n : undefined));
      const guardedNat =
        e.op === "-" &&
        typeKey(a) === "Nat" &&
        floor !== undefined &&
        floor >= (literal ?? 0n);
      t =
        bool || cmp
          ? primitive("Bool")
          : primitive(
              guardedNat
                ? "Nat"
                : e.op === "-"
                  ? "Int"
                  : a.kind === "primitive" &&
                      a.name === "Nat" &&
                      b.kind === "primitive" &&
                      b.name === "Nat"
                    ? "Nat"
                    : "Int",
            );
      // Arithmetic on a ranged value stays in its range (a checked
      // obligation): the other operand has the same range or is a literal.
      const ra = rangeOf(a),
        rb = rangeOf(b);
      if (!bool && !cmp && (ra || rb)) {
        const literal = (x: Expr) =>
          x.kind === "literal" && typeof x.value === "bigint";
        const kept =
          ra && rb
            ? ra.min === rb.min && ra.max === rb.max
              ? a
              : undefined
            : ra
              ? literal(e.right)
                ? a
                : undefined
              : literal(e.left)
                ? b
                : undefined;
        if (kept) t = kept;
        else {
          const name = (ra ?? rb)!.name;
          add(
            ctx,
            "T002",
            `${name} values combine only with ${name} values or literals; convert with a typed let, for example let v: ${name} = x;`,
            e.span,
          );
          t = errorType;
        }
      }
      if (!bool && !cmp && !guardedNat && !ra && !rb) {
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
  if (
    (e.kind === "if" || e.kind === "match") &&
    (resourceResult(ctx.ir, t) || containsResource(ctx, t))
  )
    add(
      ctx,
      "O007",
      "A conditional expression cannot choose an owned resource; use an if or match statement",
      e.span,
    );
  // A name may denote an owned collection (a parameter, or an operation's
  // created result); any other expression building or holding resources
  // (list literals, records) stays unsupported.
  else if (
    containsResource(ctx, t) &&
    !(
      resourceResult(ctx.ir, t) &&
      (e.kind === "name" || !resourceResult(ctx.ir, t)!.collection)
    ) &&
    !(e.kind === "name" && resourceCollection(ctx.ir, t))
  )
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
/** Duration arithmetic: durations add and subtract, scale by a Nat count and
 * compare with durations. */
function durationOperation(
  ctx: CheckContext,
  e: Extract<Expr, { kind: "binary" }>,
  a: Type,
  b: Type,
): Type {
  const duration = (t: Type) => typeKey(t) === "Duration" || t.kind === "error";
  const count = (t: Type) => typeKey(t) === "Nat" || t.kind === "error";
  const ok = ["+", "-", "==", "!=", "<", "<=", ">", ">="].includes(e.op)
    ? duration(a) && duration(b)
    : e.op === "*" && ((duration(a) && count(b)) || (count(a) && duration(b)));
  if (!ok)
    add(
      ctx,
      "T002",
      `Durations combine with durations by ${e.op === "*" ? "+ and -" : e.op}, and multiply by a Nat count`,
      e.span,
    );
  return primitive(["+", "-", "*"].includes(e.op) ? "Duration" : "Bool");
}
/** `min(a, b)` / `max(a, b)` in a machine: two numbers or durations. */
function machineExtreme(
  ctx: CheckContext,
  e: Extract<Expr, { kind: "call" }>,
  env: Env,
  owner: Decl,
): Type {
  const types = e.args.map((a) => expression(ctx, a.expr, env, owner));
  const [a, b] = types;
  if (
    e.args.length !== 2 ||
    e.args.some((x) => x.mode !== "value") ||
    !a ||
    !b ||
    types.some((t) => !["Nat", "Int", "Duration"].includes(typeKey(t))) ||
    (typeKey(a) === "Duration") !== (typeKey(b) === "Duration")
  ) {
    add(
      ctx,
      "T004",
      `${e.name}(a, b) takes two numbers or two durations`,
      e.span,
    );
    return errorType;
  }
  return typeKey(a) === "Nat" && typeKey(b) === "Nat"
    ? primitive("Nat")
    : typeKey(a) === "Duration"
      ? primitive("Duration")
      : primitive("Int");
}
