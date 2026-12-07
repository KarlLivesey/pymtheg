// SPDX-License-Identifier: MIT
// Expansion of a parameterised machine into the plain scalar machine the
// engines check: fixed parameters become literals, indexed state becomes one
// scalar per element, events and eventually rules get one instance per index
// binding, and an invariant with binders becomes the conjunction over every
// binding.
//
// A value fixed only by the state, an index into indexed state (`ready[i]`
// with `i` a state) or an `if` expression, is a choice: an event gets one
// instance per choice, guarded by it (`i == 1`, or the `if` test or its
// negation), so each instance is still one atomic update; an invariant or
// eventually rule is the disjunction over the choices. A state-dependent
// index also gets an invariant that it is in range wherever it is read.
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
/** The value taken at each choice point, by the point's canonical text. */
type Choices = Map<string, bigint>;
/** A choice point met while expanding: its options, each with the
 * condition under which the state takes it. */
class Undecided extends Error {
  constructor(
    readonly key: string,
    readonly options: bigint[],
    readonly condition: (option: bigint) => Expr,
    /** An index's choice when it is outside its range (`OUTSIDE`). */
    readonly outside?: Expr,
  ) {
    super("undecided");
  }
}
/** The choice of an index outside its range. */
const OUTSIDE = -1n;
/** A value's structure without its source spans. */
const keyOf = (e: unknown) =>
  JSON.stringify(e, (key, value: unknown) =>
    key === "span"
      ? undefined
      : typeof value === "bigint"
        ? `${value}n`
        : value,
  );
export function parameterised(m: Machine): boolean {
  return (
    !!m.params?.length ||
    m.states.some((s) => s.size) ||
    m.events.some((e) => e.params?.length) ||
    m.invariants.some((i) => i.params?.length) ||
    !!m.liveness?.some((l) => l.params?.length) ||
    machineExpressions(m).some(chosen)
  );
}
const chosen = (e: Expr): boolean =>
  e.kind === "quantifier" || e.kind === "if" || exprChildren(e).some(chosen);
export function expandMachine(m: Machine): Machine {
  if (!parameterised(m)) return m;
  const sizedStates = new Map(
    m.states.flatMap((s) => (s.size ? [[s.name, s.size] as const] : [])),
  );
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
  /** The element `name[index]` names, or null for a write outside its
   * range. */
  const element = (
    name: string,
    index: Expr,
    bound: Bindings,
    choices: Choices,
    write = false,
  ): string | null => {
    const size = sizes.get(name)!;
    const at = substitute(index, bound, choices);
    let value: unknown;
    try {
      value = evaluateScalar(at, {});
    } catch {
      // Fixed only by the state: one choice per element, `at == k`.
      const key = keyOf(at);
      value = choices.get(key);
      if (value === undefined)
        throw new Undecided(
          key,
          Array.from({ length: Number(size) }, (_, k) => BigInt(k)),
          (k) => ({
            kind: "binary",
            op: "==",
            left: at,
            right: { kind: "literal", value: k, span: at.span },
            span: at.span,
          }),
          inRange(at, { kind: "literal", value: size, span: at.span }, true),
        );
      // Outside its range, a read takes the first element and a write
      // writes nothing: only where it is not reached, or where its range
      // invariant reports it.
      if (value === OUTSIDE) return write ? null : `${name}[0]`;
    }
    if (typeof value !== "bigint" || value < 0n || value >= size)
      throw new ExpansionError(
        `Index ${String(value)} of ${name} is outside 0..${size - 1n}`,
        index.span,
      );
    return `${name}[${value}]`;
  };
  function substitute(e: Expr, bound: Bindings, choices: Choices): Expr {
    switch (e.kind) {
      case "if": {
        // One choice per branch: the test, or its negation.
        const test = substitute(e.test, bound, choices),
          key = keyOf(test),
          taken = choices.get(key);
        if (taken === undefined)
          throw new Undecided(key, [1n, 0n], (k) =>
            k ? test : { kind: "unary", op: "!", expr: test, span: test.span },
          );
        return substitute(taken ? e.yes : e.no, bound, choices);
      }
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
          name: element(e.base.name, e.index, bound, choices)!,
          span: e.span,
        };
      case "quantifier": {
        const size = sizeOf(e.binder.size),
          terms: Expr[] = [];
        spend(Number(size), e.span);
        for (let i = 0n; i < size; i++)
          terms.push(
            substitute(e.body, new Map(bound).set(e.binder.name, i), choices),
          );
        return combine(e.op === "all" ? "&&" : "||", terms, e.span);
      }
      case "field":
        return { ...e, base: substitute(e.base, bound, choices) };
      case "record":
        return {
          ...e,
          fields: e.fields.map((f) => ({
            ...f,
            value: substitute(f.value, bound, choices),
          })),
        };
      case "unary":
        return { ...e, expr: substitute(e.expr, bound, choices) };
      case "binary":
        return {
          ...e,
          left: substitute(e.left, bound, choices),
          right: substitute(e.right, bound, choices),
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
  /**
   * Each way the choice points met in `make` can go: the value made with
   * those choices and the conditions under which the state takes them.
   */
  function decide<T>(
    make: (choices: Choices) => T,
    span: Span,
    /** Also an index outside its range: a state predicate holds a value
     * in every state, and an event may be enabled there. */
    total = false,
  ): { value: T; conditions: Expr[] }[] {
    const out: { value: T; conditions: Expr[] }[] = [];
    const visit = (choices: Choices, conditions: Expr[]): void => {
      let value: T;
      try {
        value = make(choices);
      } catch (error) {
        if (!(error instanceof Undecided)) throw error;
        spend(error.options.length, span);
        for (const option of error.options)
          visit(new Map(choices).set(error.key, option), [
            ...conditions,
            error.condition(option),
          ]);
        if (total && error.outside)
          visit(new Map(choices).set(error.key, OUTSIDE), [
            ...conditions,
            error.outside,
          ]);
        return;
      }
      out.push({ value, conditions });
    };
    visit(new Map(), []);
    return out;
  }
  /** An expression with its choices decided: the disjunction over them,
   * each under its conditions. */
  const decided = (e: Expr, bound: Bindings): Expr =>
    combine(
      "||",
      decide((choices) => substitute(e, bound, choices), e.span, true).map(
        ({ value, conditions }) =>
          combine("&&", [...conditions, value], e.span),
      ),
      e.span,
    );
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
      const base = params?.length ? `${e.name}(${values.join(", ")})` : e.name;
      // One instance per choice its guard and updates make, each one
      // atomic update under the choice's conditions. An index outside its
      // range has an instance too: a guard need not read it (`i >= n ||
      // ready[i]`).
      const instances = decide(
        (choices) => {
          const assigned = new Set<string>();
          const updates = e.updates.flatMap(({ index, ...u }) => {
            const target = index
              ? element(u.name, index, bound, choices, true)
              : u.name;
            if (target === null) return [];
            if (assigned.has(target))
              throw new ExpansionError(
                `Event ${base} assigns ${target} twice`,
                u.span,
              );
            assigned.add(target);
            return {
              ...u,
              name: target,
              expr: substitute(u.expr, bound, choices),
            };
          });
          return { guard: substitute(e.guard, bound, choices), updates };
        },
        e.span,
        true,
      );
      for (const { value, conditions } of instances)
        events.push({
          ...e,
          name: conditions.length
            ? `${base} when ${conditions.map(text).join(" && ")}`
            : base,
          guard: combine("&&", [...conditions, value.guard], e.span),
          updates: value.updates,
        });
    }
  const invariants: Machine["invariants"] = [
    ...m.invariants,
    ...rangeInvariants(m, sizedStates),
  ].map(({ params, ...i }) => {
    const terms = all(params, i.span).map(({ bound }) =>
      decided(i.expr, bound),
    );
    return { ...i, expr: combine("&&", terms, i.span) };
  });
  // An eventually rule with binders is one rule per binding: "each acquired
  // lock is released" is not "once all are acquired, all are released".
  const liveness: Machine["liveness"] = m.liveness?.flatMap(
    ({ params, ...l }) =>
      all(params, l.span).map(({ bound, values }) => ({
        ...l,
        name: params?.length ? `${l.name}(${values.join(", ")})` : l.name,
        ...(l.after ? { after: decided(l.after, bound) } : {}),
        expr: decided(l.expr, bound),
      })),
  );
  const { params: _params, ...rest } = m;
  void _params;
  const clock = m.clock && {
    ...m.clock,
    ...(m.clock.guard ? { guard: decided(m.clock.guard, fixed) } : {}),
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

/**
 * For each read or write of indexed state at an index the state decides
 * (`ready[selected]`), an invariant that the index is in range wherever it
 * is reached: a guard's reads where the `&&`, `||` or `if` around them
 * evaluates them, an update's under its event's guard. The invariant takes
 * its event's (or invariant's) binders.
 */
function rangeInvariants(
  m: Machine,
  sized: ReadonlyMap<string, Expr>,
): Machine["invariants"] {
  const stateNames = new Set(m.states.map((s) => s.name));
  const decidedByState = (e: Expr): boolean =>
    (e.kind === "name" && stateNames.has(e.name)) ||
    exprChildren(e).some(decidedByState);
  const out: Machine["invariants"] = [];
  const seen = new Set<string>(),
    names = new Set(m.invariants.map((i) => i.name));
  const visit = (
    e: Expr,
    reached: Expr | null,
    owner: string,
    params: Machine["invariants"][number]["params"],
  ): void => {
    const span = e.span;
    if (e.kind === "binary" && (e.op === "&&" || e.op === "||")) {
      visit(e.left, reached, owner, params);
      const left =
        e.op === "&&"
          ? e.left
          : ({ kind: "unary", op: "!", expr: e.left, span } as Expr);
      visit(e.right, both(reached, left), owner, params);
      return;
    }
    if (e.kind === "if") {
      visit(e.test, reached, owner, params);
      visit(e.yes, both(reached, e.test), owner, params);
      visit(
        e.no,
        both(reached, { kind: "unary", op: "!", expr: e.test, span }),
        owner,
        params,
      );
      return;
    }
    if (
      e.kind === "index" &&
      e.base.kind === "name" &&
      sized.has(e.base.name) &&
      decidedByState(e.index)
    )
      check(e.base.name, e.index, reached, owner, params);
    for (const c of exprChildren(e)) visit(c, reached, owner, params);
  };
  const check = (
    name: string,
    index: Expr,
    reached: Expr | null,
    owner: string,
    params: Machine["invariants"][number]["params"],
    role = "",
  ) => {
    const span = index.span;
    const within = inRange(index, sized.get(name)!, false);
    const expr: Expr = reached
      ? {
          kind: "binary",
          op: "||",
          left: { kind: "unary", op: "!", expr: reached, span },
          right: within,
          span,
        }
      : within;
    const key = keyOf({ expr, params });
    if (seen.has(key)) return;
    seen.add(key);
    // One name per read: its index and where it is read.
    let label = `${name}[${text(index)}] in range (${owner}${role})`;
    for (let n = 2; names.has(label); n++)
      label = `${name}[${text(index)}] in range (${owner}, read ${n})`;
    names.add(label);
    out.push({
      name: label,
      ...(params?.length ? { params } : {}),
      expr,
      span,
    });
  };
  for (const e of m.events) {
    visit(e.guard, null, e.name, e.params);
    for (const u of e.updates) {
      if (u.index) {
        visit(u.index, e.guard, e.name, e.params);
        if (decidedByState(u.index) && sized.has(u.name))
          check(u.name, u.index, e.guard, e.name, e.params, ", write");
      }
      visit(u.expr, e.guard, e.name, e.params);
    }
  }
  for (const i of m.invariants) visit(i.expr, null, i.name, i.params);
  return out;
}
/** `0 <= index < size`, or (`outside`) its negation. */
function inRange(index: Expr, size: Expr, outside: boolean): Expr {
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
  return outside ? { kind: "unary", op: "!", expr: within, span } : within;
}
/** `a && b`, or `b` alone with nothing before it. */
function both(a: Expr | null, b: Expr): Expr {
  return a ? { kind: "binary", op: "&&", left: a, right: b, span: b.span } : b;
}
/** An expression's source-like text, for an instance or invariant name. */
function text(e: Expr): string {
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
