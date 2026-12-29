// SPDX-License-Identifier: MIT
import type { Expr, TypeRef } from "../language/ast.js";
import { exprChildren, nodeKey } from "../language/ast.js";
import type { Span } from "../shared/identity.js";
import { relate, relations } from "./facts-relations.js";
export type Fact = (
  | {
      kind: "integer";
      min: bigint | null;
      max: bigint | null;
      excluded?: bigint[];
    }
  | { kind: "boolean"; value: boolean | null }
  | { kind: "unknown" }
) & {
  bindingId?: string;
  assumptions?: string[];
  predicate?: { expression: Expr; bindings: [string, Fact | undefined][] };
};
export type Facts = Map<string, Fact>;
export const unknown: Fact = { kind: "unknown" };
/**
 * The fact key of a named value or a field path on one (`c`, `c.n`, `c.a.b`).
 * A field path is tracked as its own fact; locals bind once per scope (N001),
 * so a field fact cannot outlive the value it describes.
 */
export function pathKey(e: Expr): string | undefined {
  if (e.kind === "name") return e.name;
  if (e.kind !== "field") return undefined;
  const base = pathKey(e.base);
  return base === undefined ? undefined : `${base}.${e.name}`;
}
/** The receiver of a method call: the parsed field path (`o.a.m(x)`), or
 * the local its name starts with (`s.m(x)`); undefined for a plain call. */
export function callReceiver(
  e: Extract<Expr, { kind: "call" }>,
): Expr | undefined {
  if (e.receiver) return e.receiver;
  const dot = e.name.indexOf(".");
  return dot > 0
    ? { kind: "name", name: e.name.slice(0, dot), span: e.span }
    : undefined;
}
/** Transform the child expressions used in scalar fact analysis. */
export function mapFactChildren(
  expr: Expr,
  visit: (child: Expr) => Expr,
): Expr {
  switch (expr.kind) {
    case "binary":
      return { ...expr, left: visit(expr.left), right: visit(expr.right) };
    case "unary":
      return { ...expr, expr: visit(expr.expr) };
    case "field":
      return { ...expr, base: visit(expr.base) };
    case "call":
      return {
        ...expr,
        args: expr.args.map((a) => ({ ...a, expr: visit(a.expr) })),
      };
    case "record":
      return {
        ...expr,
        fields: expr.fields.map((f) => ({ ...f, value: visit(f.value) })),
        ...(expr.base ? { base: visit(expr.base) } : {}),
      };
    case "list":
      return { ...expr, items: expr.items.map(visit) };
    case "if":
      return {
        ...expr,
        test: visit(expr.test),
        yes: visit(expr.yes),
        no: visit(expr.no),
      };
    case "match":
      return {
        ...expr,
        expr: visit(expr.expr),
        arms: expr.arms.map((a) => ({ ...a, value: visit(a.value) })),
      };
    default:
      return expr;
  }
}
/** Read field paths as facts, optionally resolving names in the expression's scope. */
export function fieldPathsAsNames(
  e: Expr,
  resolve?: (path: string) => string,
): Expr {
  const key = e.kind === "field" || resolve ? pathKey(e) : undefined;
  if (key !== undefined)
    return { kind: "name", name: resolve ? resolve(key) : key, span: e.span };
  switch (e.kind) {
    case "binary":
      return {
        ...e,
        left: fieldPathsAsNames(e.left, resolve),
        right: fieldPathsAsNames(e.right, resolve),
      };
    case "unary":
      return { ...e, expr: fieldPathsAsNames(e.expr, resolve) };
    default:
      return e;
  }
}
/**
 * A callee's view of its arguments: each parameter's fact, and what is known
 * of the fields of a named argument, under the parameter's own path.
 */
export function argumentFacts(
  params: { name: string }[],
  args: (Expr | undefined)[],
  env: Facts,
  value: (arg: Expr) => Fact,
): Facts {
  const facts: Facts = new Map();
  const passed: [string, string][] = [];
  params.forEach((p, i) => {
    const arg = args[i];
    facts.set(p.name, arg ? value(arg) : unknown);
    const path = arg && pathKey(arg);
    if (path !== undefined) {
      passed.push([path, p.name]);
      for (const [key, known] of env)
        if (key.startsWith(`${path}.`))
          facts.set(p.name + key.slice(path.length), known);
    }
  });
  // A relation between two passed values holds between their parameters.
  const renamed = (key: string) => {
    const at = passed.find(
      ([path]) => key === path || key.startsWith(`${path}.`),
    );
    return at && at[1] + key.slice(at[0].length);
  };
  for (const r of relations(env)) {
    const x = renamed(r.x),
      y = renamed(r.y);
    if (x !== undefined && y !== undefined && x !== y)
      relate(facts, x, y, r.min, r.max);
  }
  return facts;
}
/** What binds a name, or gives it another value, begins with no more than is
 * known of that value: what was kept under the name goes, and what other facts
 * say by it is of the binding before (`bindingId`). Two blocks one after the
 * other can both keep something as `ok`. */
export function bindFact(
  env: Facts,
  name: string,
  at: Span,
  value: Fact = unknown,
): void {
  forgetPaths(env, name);
  env.set(name, { ...value, bindingId: nodeKey(at) });
}
/** Drop the facts of a value's paths (`xs.count`) when it is rebound. */
export function forgetPaths(env: Facts, name: string): void {
  for (const key of env.keys()) if (key.startsWith(`${name}.`)) env.delete(key);
}
/** A local immutable Boolean alias may refine only the exact bindings it captured. */
export function rememberPredicate(
  value: Fact,
  expression: Expr,
  env: Facts,
): Fact {
  if (value.kind !== "boolean" || value.value !== null) return value;
  const names = new Set<string>();
  function visit(e: Expr) {
    if (e.kind === "name") names.add(e.name);
    for (const child of exprChildren(e)) visit(child);
  }
  visit(expression);
  return {
    ...value,
    predicate: {
      expression,
      bindings: [...names].map((name) => [name, env.get(name)]),
    },
  };
}
export function typeFact(type: TypeRef, max: bigint | null = null): Fact {
  return type.name === "Bool"
    ? { kind: "boolean", value: null }
    : ["Nat", "Int"].includes(type.name)
      ? { kind: "integer", min: type.name === "Nat" ? 0n : null, max }
      : unknown;
}
// A path condition can itself depend on an assumed result, even if a later
// call uses only literals. Keep that dependency with the branch environment.
export const pathFact = "\0contract-path";
/** Interval proofs can establish safety without proving that a source path exists. */
export const conditionalPath = "\0contract-conditional-path";
const infeasibleFact = "\0contract-infeasible";
export function markInfeasible(env: Facts): void {
  env.set(infeasibleFact, { kind: "integer", min: 1n, max: 0n });
}
export function expressionAssumptions(e: Expr, env: Facts): string[] {
  const found = new Set(env.get(pathFact)?.assumptions ?? []);
  function visit(node: Expr): void {
    if (node.kind === "name")
      for (const value of env.get(node.name)?.assumptions ?? [])
        found.add(value);
    for (const child of exprChildren(node)) visit(child);
  }
  visit(e);
  return [...found];
}
/** Conservative join of surviving paths; never carry one branch's narrowing across another.
 * Where the paths have bound a name otherwise (`at` is where they part), what
 * it is from there on is a binding of its own: a comparison made after it says
 * nothing of what another join leaves under that name. */
export function joinFacts(paths: Facts[], at?: Span): Facts {
  if (!paths.length) return new Map();
  const joined = new Map(paths[0]);
  for (const next of paths.slice(1)) {
    for (const name of new Set([...joined.keys(), ...next.keys()])) {
      const a = joined.get(name) ?? unknown,
        b = next.get(name) ?? unknown;
      const assumptions = [
        ...new Set([...(a.assumptions ?? []), ...(b.assumptions ?? [])]),
      ];
      let value: Fact = unknown;
      if (a.kind === "integer" && b.kind === "integer") {
        const excluded = new Set([
          ...(a.excluded ?? []),
          ...(b.excluded ?? []),
        ]);
        const gap = (low: bigint | null, high: bigint | null) => {
          if (low !== null && high !== null && high > low && high - low <= 33n)
            for (let n = low + 1n; n < high; n++) excluded.add(n);
        };
        gap(a.max, b.min);
        gap(b.max, a.min);
        const outside = (range: typeof a, n: bigint) =>
          (range.min !== null && n < range.min) ||
          (range.max !== null && n > range.max) ||
          range.excluded?.includes(n);
        value = {
          kind: "integer",
          excluded: [...excluded]
            .filter((n) => outside(a, n) && outside(b, n))
            .slice(0, 32),
          min:
            a.min === null || b.min === null
              ? null
              : a.min < b.min
                ? a.min
                : b.min,
          max:
            a.max === null || b.max === null
              ? null
              : a.max > b.max
                ? a.max
                : b.max,
        };
      } else if (a.kind === "boolean" && b.kind === "boolean")
        value = {
          kind: "boolean",
          value: a.value === b.value ? a.value : null,
        };
      if (a.bindingId && a.bindingId === b.bindingId)
        value = { ...value, bindingId: a.bindingId };
      else if (at && a.bindingId !== b.bindingId)
        value = { ...value, bindingId: `${nodeKey(at)}/join` };
      if (
        value.kind === "boolean" &&
        a.predicate &&
        a.predicate === b.predicate
      )
        value = { ...value, predicate: a.predicate };
      joined.set(name, assumptions.length ? { ...value, assumptions } : value);
    }
  }
  return joined;
}
export function feasible(env: Facts): boolean {
  return [...env.values()].every(
    (f) =>
      f.kind !== "integer" ||
      f.min === null ||
      f.max === null ||
      (f.min <= f.max && !(f.min === f.max && f.excluded?.includes(f.min))),
  );
}
