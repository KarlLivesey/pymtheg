// SPDX-License-Identifier: MIT
/**
 * Discrete time for a machine with `clock <step>`. Time is counted in whole
 * clock steps: every duration becomes its number of steps, and one that is
 * not a whole number of steps is refused rather than rounded. Time passes by
 * an implicit `tick` event, enabled while the clock guard holds and fair (time
 * does not stop for ever), that advances every timer by one step at once.
 * Events take no time.
 *
 * A timer `t upto B` counts 0..B, plus one value for "more than B" where it
 * then stays. So a timer is exact only against durations up to B: it may be
 * compared with a fixed duration up to B or with a Duration state whose
 * range ends at or below B, and reset to a fixed duration up to B. Any other
 * use of a timer is refused.
 */
import type { Expr, Machine } from "../language/ast.js";
import { exprChildren } from "../language/ast.js";
import { formatDuration } from "../language/lexer.js";
import { ExpansionError } from "./machine-expand.js";

const comparisons = new Set(["==", "!=", "<", "<=", ">", ">="]);
/** The implicit clock event. The space keeps it apart from every event a
 * source can name, including composed `M.e` and expanded `e(0)` names. */
export const CLOCK_EVENT = "clock tick";

export function timeMachine(m: Machine): Machine {
  const durations = m.states.filter((s) => s.type.name === "Duration");
  if (!m.clock) {
    if (durations[0])
      throw new ExpansionError(
        `${durations[0].name} is a Duration, which counts in clock steps: add a clock to ${m.name}, for example clock 1min;`,
        durations[0].span,
      );
    return m;
  }
  const step = m.clock.step;
  const steps = (ms: bigint, at: Expr | Machine["states"][number]): bigint => {
    if (ms % step !== 0n)
      throw new ExpansionError(
        `${formatDuration(ms)} is not a whole number of clock steps (${formatDuration(step)}); use a finer clock or a multiple of it`,
        at.span,
      );
    return ms / step;
  };
  /** Timer name to its bound in steps; the value bound + 1 is "more". */
  const timers = new Map(
    durations
      .filter((s) => s.timer)
      .map((s) => [s.name, steps(s.max!, s)] as const),
  );
  const bounded = new Map(
    durations
      .filter((s) => !s.timer)
      .map((s) => [s.name, steps(s.max!, s)] as const),
  );
  const refuse = (name: string, at: Expr): never => {
    throw new ExpansionError(
      `Timer ${name} is exact only up to its bound ${formatDuration(timers.get(name)! * step)}: compare it with a duration up to that bound, or reset it to one`,
      at.span,
    );
  };
  /** Steps of an operand compared with a timer, when exact. */
  const limit = (e: Expr): bigint | undefined =>
    e.kind === "literal" && e.duration && typeof e.value === "bigint"
      ? steps(e.value, e)
      : e.kind === "name"
        ? bounded.get(e.name)
        : undefined;
  /** The timer an operand reads: `t`, or `t[i]` of an indexed timer (a
   * machine not yet expanded, as scaffolds lower it). */
  const timerOf = (x: Expr): string | undefined =>
    x.kind === "name" && timers.has(x.name)
      ? x.name
      : x.kind === "index" && x.base.kind === "name" && timers.has(x.base.name)
        ? x.base.name
        : undefined;
  const convert = (e: Expr): Expr => {
    if (e.kind === "literal" && e.duration && typeof e.value === "bigint")
      return { kind: "literal", value: steps(e.value, e), span: e.span };
    const bare = timerOf(e);
    if (bare) refuse(bare, e);
    if (e.kind === "binary" && comparisons.has(e.op)) {
      const timer = [e.left, e.right].find((x) => timerOf(x));
      if (timer) {
        const name = timerOf(timer)!,
          other = timer === e.left ? e.right : e.left,
          bound = limit(other);
        if (bound === undefined || bound > timers.get(name)!)
          refuse(name, e);
        const read =
          timer.kind === "index"
            ? { ...timer, index: convert(timer.index) }
            : timer;
        return timer === e.left
          ? { ...e, left: read, right: convert(other) }
          : { ...e, left: convert(other), right: read };
      }
    }
    switch (e.kind) {
      case "unary":
        return { ...e, expr: convert(e.expr) };
      case "binary":
        return { ...e, left: convert(e.left), right: convert(e.right) };
      case "call":
        return {
          ...e,
          args: e.args.map((a) => ({ ...a, expr: convert(a.expr) })),
        };
      // Indexed state and quantifiers, in a machine not yet expanded.
      case "index":
        return { ...e, base: convert(e.base), index: convert(e.index) };
      case "quantifier":
        return { ...e, body: convert(e.body) };
      default:
        if (exprChildren(e).length)
          throw new ExpansionError(`Unsupported time expression`, e.span);
        return e;
    }
  };
  const reset = (name: string, e: Expr): Expr => {
    const bound = limit(e);
    if (
      e.kind !== "literal" ||
      bound === undefined ||
      bound > timers.get(name)!
    )
      refuse(name, e);
    return convert(e);
  };
  const states = m.states.map((s) => {
    if (s.type.name !== "Duration") return { ...s, init: convert(s.init) };
    const { timer: _timer, ...rest } = s;
    void _timer;
    const max = timers.get(s.name);
    return {
      ...rest,
      type: { ...s.type, name: "Nat" },
      min: steps(s.min!, s),
      max: max === undefined ? bounded.get(s.name)! : max + 1n,
      init: max === undefined ? convert(s.init) : reset(s.name, s.init),
    };
  });
  const events = m.events.map((e) => ({
    ...e,
    guard: convert(e.guard),
    updates: e.updates.map((u) => ({
      ...u,
      expr: timers.has(u.name) ? reset(u.name, u.expr) : convert(u.expr),
    })),
  }));
  const span = m.clock.span;
  const literal = (value: bigint | boolean): Expr => ({
    kind: "literal",
    value,
    span,
  });
  const tick: Machine["events"][number] = {
    name: CLOCK_EVENT,
    fair: true,
    guard: m.clock.guard ? convert(m.clock.guard) : literal(true),
    updates: [...timers].map(([name, bound]) => ({
      name,
      // Saturates at bound + 1, "more than the bound".
      expr: {
        kind: "call",
        name: "min",
        args: [
          {
            mode: "value",
            expr: {
              kind: "binary",
              op: "+",
              left: { kind: "name", name, span },
              right: literal(1n),
              span,
            },
          },
          { mode: "value", expr: literal(bound + 1n) },
        ],
        span,
      },
      span,
    })),
    span,
  };
  return {
    ...m,
    states,
    events: [...events, tick],
    invariants: m.invariants.map((i) => ({ ...i, expr: convert(i.expr) })),
    ...(m.liveness
      ? {
          liveness: m.liveness.map((l) => ({
            ...l,
            ...(l.after ? { after: convert(l.after) } : {}),
            expr: convert(l.expr),
          })),
        }
      : {}),
  };
}
