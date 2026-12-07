// SPDX-License-Identifier: MIT
// Expansion of a parameterised machine into the plain scalar machine the
// engines check: fixed parameters become literals, indexed state becomes one
// scalar per element, events and eventually rules get one instance per index
// binding, and an invariant with binders becomes the conjunction over every
// binding.
import type { Expr, Machine, MachineIndex } from "../language/ast.js";
import { exprChildren, machineExpressions } from "../language/ast.js";
import { evaluateScalar } from "../shared/scalar-expression.js";
import type { Span } from "../shared/identity.js";
/** Largest expanded machine (states + event instances + invariant terms). */
export const EXPANSION_LIMIT = 4096;
export class ExpansionError extends Error {
  constructor(
    /** The refusal without its source offset, for a located finding. */
    readonly reason: string,
    readonly span: Span,
  ) {
    super(`${reason} at ${span.start}`);
  }
}
type Bindings = Map<string, bigint>;
export function parameterised(m: Machine): boolean {
  return (
    !!m.params?.length ||
    m.states.some((s) => s.size) ||
    m.events.some((e) => e.params?.length) ||
    m.invariants.some((i) => i.params?.length) ||
    !!m.liveness?.some((l) => l.params?.length) ||
    machineExpressions(m).some(quantified)
  );
}
const quantified = (e: Expr): boolean =>
  e.kind === "quantifier" || exprChildren(e).some(quantified);
export function expandMachine(m: Machine): Machine {
  if (!parameterised(m)) return m;
  const fixed: Bindings = new Map(
    (m.params ?? []).map((p) => [p.name, p.value]),
  );
  const sizes = new Map<string, bigint>();
  let budget = EXPANSION_LIMIT;
  const spend = (n: number, span: Span): void => {
    budget -= n;
    if (budget < 0)
      throw new ExpansionError(
        `Machine ${m.name} expands beyond ${EXPANSION_LIMIT} states, event instances and invariant terms; lower its parameters`,
        span,
      );
  };
  const sizeOf = (size: Expr): bigint => {
    if (size.kind === "literal" && typeof size.value === "bigint")
      return size.value;
    if (size.kind === "name" && fixed.has(size.name))
      return fixed.get(size.name)!;
    throw new ExpansionError(
      "A size is an integer or a machine parameter",
      size.span,
    );
  };
  const element = (name: string, index: Expr, bound: Bindings): string => {
    const size = sizes.get(name)!;
    let value: unknown;
    try {
      value = evaluateScalar(substitute(index, bound), {});
    } catch {
      throw new ExpansionError(
        `The index of ${name} must be fixed by event or invariant binders and machine parameters`,
        index.span,
      );
    }
    if (typeof value !== "bigint" || value < 0n || value >= size)
      throw new ExpansionError(
        `Index ${String(value)} of ${name} is outside 0..${size - 1n}`,
        index.span,
      );
    return `${name}[${value}]`;
  };
  function substitute(e: Expr, bound: Bindings): Expr {
    switch (e.kind) {
      case "name": {
        const v = bound.get(e.name) ?? fixed.get(e.name);
        return v === undefined
          ? e
          : { kind: "literal", value: v, span: e.span };
      }
      case "index":
        if (e.base.kind !== "name" || !sizes.has(e.base.name))
          throw new ExpansionError("Only indexed state is indexed", e.span);
        return {
          kind: "name",
          name: element(e.base.name, e.index, bound),
          span: e.span,
        };
      case "quantifier": {
        const size = sizeOf(e.binder.size),
          terms: Expr[] = [];
        spend(Number(size), e.span);
        for (let i = 0n; i < size; i++)
          terms.push(substitute(e.body, new Map(bound).set(e.binder.name, i)));
        return combine(e.op === "all" ? "&&" : "||", terms, e.span);
      }
      case "field":
        return { ...e, base: substitute(e.base, bound) };
      case "record":
        return {
          ...e,
          fields: e.fields.map((f) => ({
            ...f,
            value: substitute(f.value, bound),
          })),
        };
      case "unary":
        return { ...e, expr: substitute(e.expr, bound) };
      case "binary":
        return {
          ...e,
          left: substitute(e.left, bound),
          right: substitute(e.right, bound),
        };
      default:
        return e;
    }
  }
  const all = (
    binders: MachineIndex[] | undefined,
    span: Span,
  ): { bound: Bindings; values: bigint[] }[] => {
    let out = [{ bound: new Map(fixed), values: [] as bigint[] }];
    for (const b of binders ?? []) {
      const size = sizeOf(b.size),
        next: typeof out = [];
      spend(out.length * Number(size), span);
      for (const o of out)
        for (let i = 0n; i < size; i++)
          next.push({
            bound: new Map(o.bound).set(b.name, i),
            values: [...o.values, i],
          });
      out = next;
    }
    return out;
  };
  const states: Machine["states"] = [];
  for (const { size, ...s } of m.states) {
    if (!size) {
      states.push(s);
      continue;
    }
    const n = sizeOf(size);
    spend(Number(n), s.span);
    sizes.set(s.name, n);
    for (let i = 0n; i < n; i++) states.push({ ...s, name: `${s.name}[${i}]` });
  }
  const events: Machine["events"] = [];
  for (const { params, ...e } of m.events)
    for (const { bound, values } of all(params, e.span)) {
      const name = params?.length ? `${e.name}(${values.join(", ")})` : e.name,
        assigned = new Set<string>();
      const updates = e.updates.map(({ index, ...u }) => {
        const target = index ? element(u.name, index, bound) : u.name;
        if (assigned.has(target))
          throw new ExpansionError(
            `Event ${name} assigns ${target} twice`,
            u.span,
          );
        assigned.add(target);
        return { ...u, name: target, expr: substitute(u.expr, bound) };
      });
      events.push({
        ...e,
        name,
        guard: substitute(e.guard, bound),
        updates,
      });
    }
  const invariants: Machine["invariants"] = m.invariants.map(
    ({ params, ...i }) => {
      const terms = all(params, i.span).map(({ bound }) =>
        substitute(i.expr, bound),
      );
      return { ...i, expr: combine("&&", terms, i.span) };
    },
  );
  // An eventually rule with binders is one rule per binding: "each acquired
  // lock is released" is not "once all are acquired, all are released".
  const liveness: Machine["liveness"] = m.liveness?.flatMap(
    ({ params, ...l }) =>
      all(params, l.span).map(({ bound, values }) => ({
        ...l,
        name: params?.length ? `${l.name}(${values.join(", ")})` : l.name,
        ...(l.after ? { after: substitute(l.after, bound) } : {}),
        expr: substitute(l.expr, bound),
      })),
  );
  const { params: _params, ...rest } = m;
  void _params;
  const clock = m.clock && {
    ...m.clock,
    ...(m.clock.guard ? { guard: substitute(m.clock.guard, fixed) } : {}),
  };
  return {
    ...rest,
    states,
    events,
    invariants,
    ...(liveness ? { liveness } : {}),
    ...(clock ? { clock } : {}),
  };
}
/** A balanced `&&`/`||` tree, so evaluation depth grows with log(terms). */
function combine(op: "&&" | "||", terms: Expr[], span: Span): Expr {
  if (!terms.length) return { kind: "literal", value: op === "&&", span };
  if (terms.length === 1) return terms[0]!;
  const half = Math.floor(terms.length / 2);
  return {
    kind: "binary",
    op,
    left: combine(op, terms.slice(0, half), span),
    right: combine(op, terms.slice(half), span),
    span,
  };
}
