// SPDX-License-Identifier: MIT
// What the machine expansion (machine-expand.ts) checks of a read or a
// division wherever it is reached: an index the state decides
// (`ready[selected]`) is in range, and a divisor that is not a nonzero
// literal (`pos % width`) is not zero. Each becomes an invariant, true
// wherever the read or division is not reached: a guard's where the `&&`,
// `||` or `if` around it evaluates it, an update's under its event's guard.
//
// A division is also protected, so the engines never divide by zero: each
// guard, update and state predicate first requires its reached divisors to
// be nonzero. Where one is zero its event is not enabled and its predicate
// does not hold, and the divisor's own invariant reports it.
import type { Expr, Machine } from "../language/ast.js";
import { exprChildren } from "../language/ast.js";

type Params = Machine["invariants"][number]["params"];
/** One check: what must hold, and the condition under which it is reached
 * (null: always). */
interface Need {
  label: string;
  holds: Expr;
  reached: Expr | null;
  division: boolean;
}

/** A value's structure without its source spans. */
export const keyOf = (e: unknown) =>
  JSON.stringify(e, (key, value: unknown) =>
    key === "span"
      ? undefined
      : typeof value === "bigint"
        ? `${value}n`
        : value,
  );

/**
 * Every check `e` needs, in evaluation order: each read of indexed state
 * (`sized`) at an index the state decides, each `/` or `%` whose divisor is
 * not a nonzero literal, with the condition under which it is reached.
 */
function needs(
  e: Expr,
  reached: Expr | null,
  sized: ReadonlyMap<string, Expr>,
  stateNames: ReadonlySet<string>,
  found: (need: Need) => void,
): void {
  const visit = (e: Expr, reached: Expr | null): void => {
    const span = e.span;
    if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
      visit(e.left, reached);
      visit(e.right, both(reached, e.op === "&&" ? e.left : not(e.left)));
      return;
    }
    if (e.kind === "if") {
      visit(e.test, reached);
      visit(e.yes, both(reached, e.test));
      visit(e.no, both(reached, not(e.test)));
      return;
    }
    if (e.kind === "quantifier") {
      // A check in the body holds for each binding, where that binding
      // reaches it: `all(j in n, …)` keeps the binder bound.
      needs(e.body, null, sized, stateNames, (need) =>
        found({
          ...need,
          holds: {
            kind: "quantifier",
            op: "all",
            binder: e.binder,
            body: need.reached
              ? {
                  kind: "binary",
                  op: "||",
                  left: not(need.reached),
                  right: need.holds,
                  span: need.holds.span,
                }
              : need.holds,
            span,
          },
          reached,
        }),
      );
      return;
    }
    for (const c of exprChildren(e)) visit(c, reached);
    if (
      e.kind === "index" &&
      e.base.kind === "name" &&
      sized.has(e.base.name) &&
      decidedBy(stateNames, e.index)
    )
      found({
        label: `${e.base.name}[${text(e.index)}] in range`,
        holds: inRange(e.index, sized.get(e.base.name)!, false),
        reached,
        division: false,
      });
    if (
      e.kind === "binary" &&
      (e.op === "/" || e.op === "%") &&
      !(
        e.right.kind === "literal" &&
        typeof e.right.value === "bigint" &&
        e.right.value !== 0n
      )
    )
      found({
        label: `${text(e.right)} != 0`,
        holds: {
          kind: "binary",
          op: "!=",
          left: e.right,
          right: { kind: "literal", value: 0n, span },
          span,
        },
        reached,
        division: true,
      });
  };
  visit(e, reached);
}
const decidedBy = (stateNames: ReadonlySet<string>, e: Expr): boolean =>
  (e.kind === "name" && stateNames.has(e.name)) ||
  exprChildren(e).some((c) => decidedBy(stateNames, c));

/**
 * An invariant for each check the machine's reads and divisions need,
 * named for what it checks and where: `ready[selected] in range
 * (complete)`, `width != 0 (place)`. An event's take its binders.
 */
export function obligations(
  m: Machine,
  sized: ReadonlyMap<string, Expr>,
): Machine["invariants"] {
  const stateNames = new Set(m.states.map((s) => s.name));
  const out: Machine["invariants"] = [];
  const seen = new Set<string>(),
    names = new Set(m.invariants.map((i) => i.name));
  const add = (need: Need, owner: string, params: Params, role = "") => {
    const span = need.holds.span;
    // Not reached where the condition that reaches it divides by zero;
    // true where it divides by zero itself (that divisor's check reports it).
    const holds = unlessDivisorZero(need.holds, stateNames);
    const expr: Expr = need.reached
      ? {
          kind: "binary",
          op: "||",
          left: not(protect(need.reached, stateNames)),
          right: holds,
          span,
        }
      : holds;
    const key = keyOf({ expr, params });
    if (seen.has(key)) return;
    seen.add(key);
    let label = `${need.label} (${owner}${role})`;
    for (let n = 2; names.has(label); n++)
      label = `${need.label} (${owner}, read ${n})`;
    names.add(label);
    out.push({
      name: label,
      ...(params?.length ? { params } : {}),
      expr,
      span,
    });
  };
  const walk = (e: Expr, reached: Expr | null, owner: string, p: Params) =>
    needs(e, reached, sized, stateNames, (need) => add(need, owner, p));
  for (const e of m.events) {
    walk(e.guard, null, e.name, e.params);
    for (const u of e.updates) {
      if (u.index) {
        walk(u.index, e.guard, e.name, e.params);
        if (decidedBy(stateNames, u.index) && sized.has(u.name))
          add(
            {
              label: `${u.name}[${text(u.index)}] in range`,
              holds: inRange(u.index, sized.get(u.name)!, false),
              reached: e.guard,
              division: false,
            },
            e.name,
            e.params,
            ", write",
          );
      }
      walk(u.expr, e.guard, e.name, e.params);
    }
  }
  for (const i of m.invariants) walk(i.expr, null, i.name, i.params);
  return out;
}

/** `e` evaluated only where each division it reaches has a nonzero divisor:
 * those conditions first, in evaluation order, then `e`. */
export function protect(e: Expr, stateNames: ReadonlySet<string>): Expr {
  const first = divisorsNonzero(e, null, stateNames);
  return first.length ? all([...first, e]) : e;
}
/** `e` where each division it reaches has a nonzero divisor, and true
 * elsewhere. */
function unlessDivisorZero(e: Expr, stateNames: ReadonlySet<string>): Expr {
  const first = divisorsNonzero(e, null, stateNames);
  return first.length
    ? {
        kind: "binary",
        op: "||",
        left: not(all(first)),
        right: e,
        span: e.span,
      }
    : e;
}
/** For each division `e` reaches: its divisor is nonzero where reached. */
function divisorsNonzero(
  e: Expr,
  reached: Expr | null,
  stateNames: ReadonlySet<string>,
): Expr[] {
  const out: Expr[] = [];
  needs(e, reached, new Map(), stateNames, (need) => {
    if (need.division)
      out.push(
        need.reached
          ? {
              kind: "binary",
              op: "||",
              left: not(need.reached),
              right: need.holds,
              span: need.holds.span,
            }
          : need.holds,
      );
  });
  return out;
}
/** A machine whose events, invariants, eventually rules and clock guard
 * never divide by zero (`protect`): an event also requires the divisors
 * its updates reach, after its guard. */
export function protectedMachine(m: Machine): Machine {
  const stateNames = new Set(m.states.map((s) => s.name));
  const guard = (e: Machine["events"][number]) =>
    all([
      protect(e.guard, stateNames),
      ...e.updates.flatMap((u) => [
        ...(u.index ? divisorsNonzero(u.index, null, stateNames) : []),
        ...divisorsNonzero(u.expr, null, stateNames),
      ]),
    ]);
  return {
    ...m,
    events: m.events.map((e) => ({ ...e, guard: guard(e) })),
    invariants: m.invariants.map((i) => ({
      ...i,
      expr: protect(i.expr, stateNames),
    })),
    ...(m.liveness
      ? {
          liveness: m.liveness.map((l) => ({
            ...l,
            ...(l.after ? { after: protect(l.after, stateNames) } : {}),
            expr: protect(l.expr, stateNames),
          })),
        }
      : {}),
    ...(m.clock?.guard
      ? { clock: { ...m.clock, guard: protect(m.clock.guard, stateNames) } }
      : {}),
  };
}

/** `0 <= index < size`, or (`outside`) its negation. */
export function inRange(index: Expr, size: Expr, outside: boolean): Expr {
  const span = index.span;
  const within: Expr = {
    kind: "binary",
    op: "&&",
    left: {
      kind: "binary",
      op: ">=",
      left: index,
      right: { kind: "literal", value: 0n, span },
      span,
    },
    right: { kind: "binary", op: "<", left: index, right: size, span },
    span,
  };
  return outside ? not(within) : within;
}
const not = (e: Expr): Expr => ({
  kind: "unary",
  op: "!",
  expr: e,
  span: e.span,
});
/** `a && b`, or `b` alone with nothing before it. */
function both(a: Expr | null, b: Expr): Expr {
  return a ? { kind: "binary", op: "&&", left: a, right: b, span: b.span } : b;
}
/** The conjunction of `terms`, evaluated left to right. */
function all(terms: Expr[]): Expr {
  return terms.reduce((left, right) => ({
    kind: "binary",
    op: "&&",
    left,
    right,
    span: right.span,
  }));
}
/** An expression's source-like text, for an instance or invariant name. */
export function text(e: Expr): string {
  switch (e.kind) {
    case "name":
      return e.name;
    case "literal":
      return String(e.value);
    case "unary":
      return `${e.op}${text(e.expr)}`;
    case "binary":
      return `${text(e.left)} ${e.op} ${text(e.right)}`;
    case "index":
      return `${text(e.base)}[${text(e.index)}]`;
    case "field":
      return `${text(e.base)}.${e.name}`;
    default:
      return "…";
  }
}
