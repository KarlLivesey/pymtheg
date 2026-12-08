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
import {
  inRange,
  keyOf,
  obligations,
  protect,
  protectedMachine,
  text,
} from "./machine-obligations.js";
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
  e.kind === "quantifier" ||
  e.kind === "if" ||
  (e.kind === "binary" && (e.op === "/" || e.op === "%")) ||
  exprChildren(e).some(chosen);
export function expandMachine(source: Machine): Machine {
  if (!parameterised(source)) return source;
  const sizedStates = new Map(
    source.states.flatMap((s) => (s.size ? [[s.name, s.size] as const] : [])),
  );
  // Its reads and divisions are checked where reached, and no division is
  // evaluated with a zero divisor (machine-obligations.ts).
  const checks = obligations(source, sizedStates);
  const m = protectedMachine(source);
  const stateNames = new Set(source.states.map((s) => s.name));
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
      // Keyed by the size too: the same index may be inside one array's
      // range and outside a shorter one's.
      const key = keyOf([size, at]);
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
        // A condition divides only where its divisors are nonzero, as the
        // guard and predicate it joins do (`protect`).
        for (const option of error.options)
          visit(new Map(choices).set(error.key, option), [
            ...conditions,
            protect(error.condition(option), stateNames),
          ]);
        if (total && error.outside)
          visit(new Map(choices).set(error.key, OUTSIDE), [
            ...conditions,
            protect(error.outside, stateNames),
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
  // Every event's bindings first: a machine over the limit is refused
  // before any guard is copied into an instance.
  const planned = m.events.map(({ params, ...e }) => ({
    e,
    bindings: all(params, e.span),
  }));
  for (const { e, bindings } of planned)
    for (const { bound, values } of bindings) {
      const base = values.length ? `${e.name}(${values.join(", ")})` : e.name;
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
  const invariants: Machine["invariants"] = [...m.invariants, ...checks].map(
    ({ params, ...i }) => {
      const terms = all(params, i.span).map(({ bound }) =>
        decided(i.expr, bound),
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
/** The terms joined by `op` as a balanced tree: its depth, and the
 * size of its text, grow with the logarithm of their number. */
export function combine(op: "&&" | "||", terms: Expr[], span: Span): Expr {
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
