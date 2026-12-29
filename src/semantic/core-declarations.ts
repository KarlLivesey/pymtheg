// SPDX-License-Identifier: MIT
// Declaration-level checks of callables and machines: contracts, costs,
// protocols, settlements, bodies, cancellation and machine domains.
import { evaluateScalar } from "../shared/scalar-expression.js";
import type {
  Callable,
  Expr,
  Machine,
  MachineIndex,
  Stmt,
} from "../language/ast.js";
import {
  nodeKey,
  blocks,
  declaredResultBound,
  exprChildren,
  machineExpressions,
  wildcard,
} from "../language/ast.js";
import {
  add,
  bind,
  expect,
  lookup,
  resolve,
  standsFor,
  withFloors,
  type CheckContext,
  type Env,
} from "./core-context.js";
import { expression, machineState } from "./core-expressions.js";
import { statements } from "./core-statements.js";
import {
  fieldPathType,
  machineValue,
  primitive,
  resourceResult,
  typeKey,
  variants,
} from "./core-types.js";
export function checkCallable(ctx: CheckContext, d: Callable): void {
  if (
    d.meta.creates &&
    (d.kind !== "op" ||
      !resourceResult(ctx.ir, ctx.ir.types.get(nodeKey(d.result.span))))
  )
    add(
      ctx,
      "O009",
      "creates result requires an abstract resource-valued operation",
      d.span,
    );
  if (d.meta.atomic && (d.kind !== "op" || d.meta.protocol))
    add(
      ctx,
      "B010",
      "atomic is an abstract operation assumption and cannot be combined with a protocol",
      d.span,
    );
  const env: Env = new Map();
  // A shared interface default reaches its receiver as `self`.
  const container = d.member ? ctx.ir.symbols.get(d.member.of) : undefined;
  if (container?.kind === "interface" && d.kind === "flow")
    // The language binds it, and nobody has written it: it is not asked.
    env.set("self", {
      type: { kind: "nominal", id: container.id },
      span: container.nameSpan ?? container.span,
    });
  for (const p of d.params)
    bind(ctx, env, p.name, resolve(ctx, p.type, d), p.span, p.nameSpan);
  // Neither is an expression, in which a name is looked up.
  for (const { input } of d.meta.clauses ?? []) {
    const local = input && env.get(input.name);
    if (local) standsFor(ctx, input.span, { ...local, name: input.name });
  }
  if (d.meta.protocol) {
    const p = d.meta.protocol,
      machine = lookup(ctx, p.machine, p.span, d, "assumption");
    if (d.kind !== "op")
      add(ctx, "B010", "Only abstract operations can link a protocol", p.span);
    if (!machine || machine.kind !== "machine")
      add(ctx, "B010", "Protocol must name a finite machine", p.span);
    else {
      ctx.ir.edges.push({ from: d.id, to: machine.id, kind: "assumption" });
      if (!machine.events.some((e) => e.name === p.submit))
        add(ctx, "B010", `Unknown submit event ${p.submit}`, p.span, [
          machine.span,
        ]);
      const protocolEnv: Env = new Map();
      for (const state of machine.states)
        bind(
          ctx,
          protocolEnv,
          state.name,
          resolve(ctx, state.type, machine),
          state.span,
        );
      // Outcomes may also read the call's arguments; a parameter cannot
      // share a name with a machine state variable.
      for (const param of d.params)
        bind(
          ctx,
          protocolEnv,
          param.name,
          env.get(param.name)!.type,
          param.span,
        );
      // With `creates result`, `_` in an outcome's value is the fresh
      // resource the operation creates (`outcome Ok(_) when …`).
      const created =
        d.meta.creates && resourceResult(ctx.ir, resolve(ctx, d.result, d));
      if (created)
        bind(
          ctx,
          protocolEnv,
          wildcard,
          { kind: "nominal", id: created.resource.id },
          p.span,
        );
      const seen = new Set<string>();
      for (const outcome of p.outcomes) {
        expect(
          ctx,
          expression(ctx, outcome.guard, protocolEnv, d),
          primitive("Bool"),
          outcome.guard.span,
        );
        expect(
          ctx,
          expression(
            ctx,
            outcome.value,
            protocolEnv,
            d,
            resolve(ctx, d.result, d),
          ),
          resolve(ctx, d.result, d),
          outcome.value.span,
        );
        const tag =
          outcome.value.kind === "call" || outcome.value.kind === "name"
            ? outcome.value.name
            : null;
        if (tag) seen.add(tag);
      }
      for (const tag of variants(ctx.ir, resolve(ctx, d.result, d)).keys())
        if (!seen.has(tag))
          add(ctx, "B010", `Protocol is missing outcome ${tag}`, p.span);
      if (!p.outcomes.length)
        add(ctx, "B010", "Protocol needs observable outcomes", p.span);
    }
  }
  const costEnv = new Map(env);
  // `bound result <= N` sizes an abstract operation's list or Nat result;
  // on a Result it sizes the Ok payload.
  const resultBound = () => {
    const t = resolve(ctx, d.result, d),
      sized = t.kind === "result" ? t.ok : t;
    return d.kind !== "op"
      ? `bound result states an abstract operation's result size; ${d.name}'s result size comes from its body`
      : sized.kind === "list" ||
          (sized.kind === "primitive" && sized.name === "Nat")
        ? null
        : `bound result needs a List or Nat result, or a Result whose Ok payload is one; ${d.name} returns ${typeKey(t)}`;
  };
  // The type a bound's path names (`n`, or a field path `c.max`), or
  // undefined when it names no parameter or field.
  const boundType = (path: string) => {
    const [root, ...fields] = path.split(".");
    return fieldPathType(ctx.ir, env.get(root!)?.type, fields);
  };
  Object.keys(d.meta.bounds).forEach((n, i) => {
    const span =
      d.meta.clauses?.filter((c) => c.kind === "bound")[i]?.span ?? d.span;
    if (n === "result" && declaredResultBound(d) !== undefined) {
      const problem = resultBound();
      if (problem) add(ctx, "N002", problem, span);
    } else if (n.includes(".") && !boundType(n))
      add(
        ctx,
        "N002",
        `Bound ${n} names no field of a parameter of ${d.name}. Bound a parameter, or a field path on a record parameter.`,
        span,
      );
    else if (!n.includes(".") && !env.has(n))
      add(
        ctx,
        "N002",
        `Bound ${n} names no parameter of ${d.name}. ${d.params.length ? "Choose one of: " + d.params.map((p) => p.name).join(", ") + "." : "This component has no parameters; remove the bound."}`,
        d.meta.clauses?.filter((c) => c.kind === "bound")[i]?.span ?? d.span,
      );
  });
  for (const c of d.meta.costs) {
    if (["latency", "peak_memory", "peak_live_bytes"].includes(c.metric))
      add(
        ctx,
        "K005",
        "Latency/peak memory require different algebras and are unsupported",
        c.span,
      );
    // The `time` metric counts elapsed time in durations; others count work.
    expect(
      ctx,
      expression(ctx, c.expr, costEnv, d),
      primitive(c.metric === "time" ? "Duration" : "Nat"),
      c.expr.span,
    );
    if (d.kind !== "op" && c.kind === "cost")
      add(
        ctx,
        "K001",
        "Concrete callables use overhead or budget; total cost belongs to abstract operations",
        c.span,
      );
    if (d.kind === "op" && c.kind === "overhead")
      add(ctx, "K001", "Abstract operations use cost summaries", c.span);
  }
  checkTimeClauses(ctx, d, costEnv);
  for (const e of d.meta.requires)
    expect(ctx, expression(ctx, e, env, d), primitive("Bool"), e.span);
  const postEnv = new Map(env);
  postEnv.set("result", {
    type: resolve(ctx, d.result, d),
    span: d.result.span,
  });
  for (const e of d.meta.ensures)
    expect(ctx, expression(ctx, e, postEnv, d), primitive("Bool"), e.span);
  if (d.expr) {
    const expected = resolve(ctx, d.result, d);
    expect(
      ctx,
      withFloors(ctx, d.meta.requires, () =>
        expression(ctx, d.expr!, env, d, expected),
      ),
      expected,
      d.expr.span,
      [d.result.span],
    );
  }
  if (d.body) {
    const body = d.body;
    const returns = withFloors(ctx, d.meta.requires, () =>
      statements(ctx, body, new Map(env), d, d.bodySpan),
    );
    if (!returns && typeKey(resolve(ctx, d.result, d)) !== "Unit")
      add(
        ctx,
        "C003",
        "Flow can finish without returning its declared result",
        d.span,
      );
  }
  if (d.cancel) {
    const cancelEnv = new Map(env);
    const ownLocals = (body: Stmt[]): void => {
      for (const s of body) {
        if (s.kind === "own") {
          const r = lookup(ctx, s.resource, s.span, d, "type", {
            isWanted: ({ kind }) => kind === "resource",
          });
          if (r?.kind === "resource" && !cancelEnv.has(s.name))
            bind(ctx, cancelEnv, s.name, { kind: "nominal", id: r.id }, s.span);
        }
        if (s.kind === "invoke" && s.binding) {
          const rr = resourceResult(
            ctx.ir,
            ctx.ir.info.get(nodeKey(s.span))?.type,
          );
          if (rr && !rr.wrapped && !cancelEnv.has(s.binding))
            bind(ctx, cancelEnv, s.binding, rr.value, s.span);
        }
        if (s.kind === "try") {
          const t = ctx.ir.info.get(nodeKey(s.expr.span))?.type,
            rr = resourceResult(ctx.ir, t);
          if (rr && !cancelEnv.has(s.name))
            bind(ctx, cancelEnv, s.name, rr.value, s.span);
        }
        if (s.kind === "match") {
          const t = ctx.ir.info.get(nodeKey(s.expr.span))?.type;
          if (t) {
            const vs = variants(ctx.ir, t);
            for (const arm of s.arms) {
              const payload = vs.get(arm.tag),
                rr = resourceResult(ctx.ir, payload ?? undefined);
              if (arm.binding && rr && !cancelEnv.has(arm.binding))
                bind(ctx, cancelEnv, arm.binding, rr.value, arm.span);
            }
          }
        }
        for (const b of blocks(s)) ownLocals(b);
      }
    };
    if (d.body) ownLocals(d.body);
    statements(ctx, d.cancel, cancelEnv, d, d.cancelSpan);
  }
  for (const summary of d.meta.settles) {
    const param = d.params.find((p) => p.name === summary.param);
    if (!param || param.mode !== "take")
      add(
        ctx,
        "O002",
        `Settlement requires a take parameter: ${summary.param}`,
        d.span,
      );
    const allowed = new Set([
      ...variants(ctx.ir, resolve(ctx, d.result, d)).keys(),
      "Cancelled",
      ...(typeKey(resolve(ctx, d.result, d)) === "Unit" ? ["Unit"] : []),
    ]);
    for (const v of summary.outcomes)
      if (!allowed.has(v))
        add(ctx, "O002", `Unknown settlement outcome ${v}`, d.span);
  }
}
export function checkMachine(ctx: CheckContext, d: Machine): void {
  const env: Env = new Map(),
    fixed = new Set<string>();
  for (const p of d.params ?? []) {
    bind(ctx, env, p.name, primitive("Nat"), p.span);
    fixed.add(p.name);
  }
  // A size is an integer literal or a machine parameter.
  const checkSize = (size: Expr): void => {
    if (
      !(size.kind === "literal" && typeof size.value === "bigint") &&
      !(size.kind === "name" && fixed.has(size.name))
    )
      add(
        ctx,
        "B001",
        "A size is an integer or a machine parameter, for example busy[workers]",
        size.span,
      );
  };
  for (const s of d.states) {
    if (s.size) checkSize(s.size);
    const element = resolve(ctx, s.type, d);
    bind(
      ctx,
      env,
      s.name,
      s.size ? { kind: "list", element } : element,
      s.span,
    );
  }
  const quantifierSizes = (e: Expr): void => {
    if (e.kind === "quantifier") checkSize(e.binder.size);
    exprChildren(e).forEach(quantifierSizes);
  };
  machineExpressions(d).forEach(quantifierSizes);
  // Event and invariant binders `w in workers` are Nat indices.
  const scoped = (binders: MachineIndex[] | undefined): Env => {
    const inner: Env = new Map(env);
    for (const b of binders ?? []) {
      checkSize(b.size);
      bind(ctx, inner, b.name, primitive("Nat"), b.span);
    }
    return inner;
  };
  for (const s of d.states) {
    const type = resolve(ctx, s.type, d),
      value = machineValue(ctx.ir, type);
    expect(
      ctx,
      expression(ctx, s.init, new Map(), d, type),
      type,
      s.init.span,
      [s.span],
    );
    // Duration state counts time in clock steps (machine-time.ts).
    const duration = typeKey(type) === "Duration";
    // A list of Bool, Int, Nat or enum values, at most `max` long.
    const element =
      type.kind === "list" ? machineValue(ctx.ir, type.element, true) : null;
    if (!value && !duration && !element && type.kind !== "error")
      add(
        ctx,
        "B001",
        "Machine state is Bool, Int, Nat, Duration, an enum type, a record of those or a List of Bool, Int, Nat or an enum. For a fixed number of values use indexed state, for example busy[workers]",
        s.span,
      );
    if (element && !s.length)
      add(
        ctx,
        "B001",
        `List state needs a maximum length, for example state ${s.name}: List<Nat> in 0..3 max 4 = [];`,
        s.span,
      );
    if (s.length && !element)
      add(ctx, "B001", "Only List state takes a maximum length", s.length.span);
    if (
      (value?.kind === "number" ||
        element?.kind === "number" ||
        duration ||
        (value?.kind === "record" &&
          value.fields.some((f) => f.value.kind === "number"))) &&
      (s.min === null || s.max === null)
    )
      add(
        ctx,
        "B001",
        "Integer machine state requires an explicit finite domain",
        s.span,
      );
    if (
      s.min !== null &&
      s.max !== null &&
      (s.min > s.max ||
        (["Nat", "Duration"].includes(typeKey(resolve(ctx, s.type, d))) &&
          s.min < 0n))
    )
      add(ctx, "B001", "Invalid state domain", s.span);
    if (s.min !== null && s.max !== null && s.min <= s.max) {
      try {
        const value = evaluateScalar(s.init, {});
        if (typeof value === "bigint" && (value < s.min || value > s.max))
          add(
            ctx,
            "B012",
            `Starting value ${value} for ${s.name} is outside its declared range ${s.min}..${s.max}`,
            s.init.span,
            [s.span],
          );
      } catch {
        // Unknown or unsupported initial expressions retain their existing
        // diagnostics; do not invent a constant or a successful evaluation.
      }
    }
  }
  if (d.clock) {
    if (d.clock.step <= 0n)
      add(ctx, "B001", "A clock step is longer than zero", d.clock.stepSpan);
    if (d.clock.guard)
      expect(
        ctx,
        expression(ctx, d.clock.guard, env, d),
        primitive("Bool"),
        d.clock.guard.span,
      );
  } else
    for (const s of d.states)
      if (s.type.name === "Duration")
        add(
          ctx,
          "B001",
          `${s.name} is a Duration, which counts in clock steps: add a clock to ${d.name}, for example clock 1min;`,
          s.span,
        );
  const seen = new Set<string>();
  for (const e of d.events) {
    if (seen.has(e.name)) add(ctx, "N001", `Duplicate event ${e.name}`, e.span);
    seen.add(e.name);
    const eventEnv = scoped(e.params);
    expect(
      ctx,
      expression(ctx, e.guard, eventEnv, d),
      primitive("Bool"),
      e.guard.span,
    );
    const assigned = new Set<string>();
    for (const u of e.updates) {
      if (!u.index && assigned.has(u.name))
        add(ctx, "N001", `Duplicate assignment ${u.name}`, u.span);
      assigned.add(u.name);
      // `M.s = ...` assigns another machine's state in the same step.
      const ownRecord =
        u.name.indexOf(".") > 0
          ? d.states.find(
              (s) => s.name === u.name.slice(0, u.name.indexOf(".")),
            )
          : undefined;
      if (ownRecord) {
        // `r.a = ...`: one field of record state.
        const field = u.name.slice(ownRecord.name.length + 1),
          recordType = resolve(ctx, ownRecord.type, d),
          shape = machineValue(ctx.ir, recordType),
          found =
            shape?.kind === "record" && !ownRecord.size
              ? shape.fields.find((f) => f.name === field)
              : undefined;
        if (!found)
          add(
            ctx,
            "T005",
            `${ownRecord.name} has no field ${field} to assign`,
            u.span,
          );
        else
          expect(
            ctx,
            expression(ctx, u.expr, eventEnv, d, found.type),
            found.type,
            u.expr.span,
            [ownRecord.span],
          );
        continue;
      }
      const dot = u.name.indexOf(".");
      const other =
        dot > 0
          ? machineState(
              ctx,
              d,
              u.name.slice(0, dot),
              u.name.slice(dot + 1),
              u.span,
            )
          : undefined;
      const state =
        dot > 0
          ? (other?.state ?? undefined)
          : d.states.find((s) => s.name === u.name);
      const target =
        dot > 0
          ? state && other
            ? { type: other.type, span: state.span }
            : undefined
          : state
            ? env.get(u.name)
            : undefined;
      if (dot > 0 && other && !other.state)
        add(
          ctx,
          "N002",
          `Machine parameter ${u.name} is fixed and cannot be assigned`,
          u.span,
        );
      else if (dot > 0) {
        // Reported by machineState.
      } else if (!target)
        add(
          ctx,
          "N002",
          fixed.has(u.name)
            ? `Machine parameter ${u.name} is fixed and cannot be assigned`
            : `Unknown state ${u.name}`,
          u.span,
        );
      else if (!state!.size !== !u.index)
        add(
          ctx,
          "B001",
          state!.size
            ? `${u.name} is indexed state: assign one element, for example ${u.name}[w] = ...`
            : `${u.name} is not indexed state`,
          u.span,
        );
      if (u.index)
        expect(
          ctx,
          expression(ctx, u.index, eventEnv, d),
          primitive("Nat"),
          u.index.span,
        );
      // Indexed state is assigned one element; List state a whole list.
      const elementType =
        target?.type.kind === "list" && !state?.length
          ? target.type.element
          : target?.type;
      const t = withFloors(ctx, [e.guard], () =>
        expression(ctx, u.expr, eventEnv, d, elementType),
      );
      if (target && elementType)
        expect(
          ctx,
          t,
          elementType,
          u.expr.span,
          [target.span],
          state && state.min !== null && state.max !== null
            ? `Change Nat to Int in the declaration of ${state.name}, keeping its range: \`state ${state.name}: Int in ${state.min}..${state.max} = ${ctx.sourcesByFile.get(state.init.span.file)?.text.slice(state.init.span.start, state.init.span.end) ?? "0"};\``
            : undefined,
        );
    }
  }
  for (const i of d.invariants) {
    if (seen.has(i.name))
      add(ctx, "N001", `Duplicate machine member ${i.name}`, i.span);
    seen.add(i.name);
    expect(
      ctx,
      expression(ctx, i.expr, scoped(i.params), d),
      primitive("Bool"),
      i.span,
    );
  }
  for (const l of d.liveness ?? []) {
    if (seen.has(l.name))
      add(ctx, "N001", `Duplicate machine member ${l.name}`, l.span);
    seen.add(l.name);
    const ruleEnv = scoped(l.params);
    for (const e of l.after ? [l.after, l.expr] : [l.expr])
      expect(ctx, expression(ctx, e, ruleEnv, d), primitive("Bool"), e.span);
  }
}
/** A rule can come from the machine, a composing machine or the requested check. */
export function checkMachineHasRules(ctx: CheckContext, d: Machine): void {
  const composed = ctx.ir.edges.some(
    (e) =>
      e.to === d.id &&
      e.from !== d.id &&
      e.kind === "assumption" &&
      ctx.ir.symbols.get(e.from)?.kind === "machine",
  );
  if (
    !d.states.length ||
    (!d.invariants.length &&
      !d.liveness?.length &&
      !composed &&
      ctx.ir.machineCheckEntry !== d.id)
  )
    add(
      ctx,
      "B001",
      "An event model needs at least one state and at least one rule (invariant or eventually) to check",
      d.span,
    );
}
/** `timeout d` bounds an operation's time and makes Timeout one of its
 * outcomes, so callers handle it; `deadline d` is a flow's time budget. */
function checkTimeClauses(ctx: CheckContext, d: Callable, env: Env): void {
  const { timeout, deadline } = d.meta;
  for (const clause of [timeout, deadline])
    if (clause)
      expect(
        ctx,
        expression(ctx, clause.expr, env, d),
        primitive("Duration"),
        clause.expr.span,
      );
  if (timeout && d.kind !== "op")
    add(
      ctx,
      "K001",
      "A timeout belongs to an abstract operation; a flow states a deadline",
      timeout.span,
    );
  if (
    timeout &&
    d.kind === "op" &&
    !variants(ctx.ir, resolve(ctx, d.result, d)).has("Timeout")
  )
    add(
      ctx,
      "T005",
      `${d.name} can time out, so its result needs a Timeout outcome, for example Result<T, E> where E has a Timeout variant`,
      timeout.span,
    );
  if (deadline && d.kind !== "flow")
    add(
      ctx,
      "K001",
      "A deadline belongs to a flow; an abstract operation states a timeout or a time cost",
      deadline.span,
    );
}
