// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import {
  argumentFacts,
  feasible,
  fieldPathsAsNames,
  joinFacts,
  markInfeasible,
  type Facts,
} from "./facts-core.js";
import { affine, integerConstant } from "./facts-affine.js";
import {
  relate,
  relateLinear,
  unitDifference,
} from "./facts-relations.js";
import { fact, truth } from "./facts-evaluate.js";
/** Resolve pure-rule projections from the same IR before range refinement.
 * Source execution and witness provenance continue to use original expressions. */
export function refineResolved(
  ir: ProjectIR,
  env: Facts,
  e: Expr,
  positive: boolean,
): void {
  let visits = 0;
  function map(expr: Expr, visit: (child: Expr) => Expr): Expr {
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
  function expand(expr: Expr, depth = 0): Expr {
    if (++visits > 12000 || depth > 64) return expr;
    if (expr.kind === "name") {
      const old = env.get(expr.name),
        predicate = old?.predicate;
      if (
        predicate?.bindings.every(([name, value]) =>
          value?.bindingId
            ? env.get(name)?.bindingId === value.bindingId
            : env.get(name) === value,
        )
      ) {
        const projected = expand(predicate.expression, depth + 1);
        if (visits <= 12000)
          env.set(expr.name, {
            ...old!,
            predicate: { ...predicate, expression: projected },
          });
      }
      return expr;
    }
    if (expr.kind === "call") {
      const target = ir.info.get(nodeKey(expr.span))?.target,
        d = target ? ir.symbols.get(target) : undefined;
      if (
        d?.kind === "rule" &&
        d.expr &&
        d.params.length === expr.args.length
      ) {
        const values = argumentFacts(
          d.params,
          expr.args.map((a) => a.expr),
          env,
          (arg) => fact(ir, arg, env),
        );
        if (d.meta.requires.every((c) => truth(ir, c, values) === true)) {
          const args = new Map(
            d.params.map((p, i) => [p.name, expr.args[i]!.expr]),
          );
          function substitute(body: Expr): Expr {
            if (++visits > 12000) return body;
            return body.kind === "name"
              ? (args.get(body.name) ?? body)
              : map(body, substitute);
          }
          // Do not project a partially substituted body into the caller scope.
          const body = substitute(d.expr);
          if (visits > 12000) return expr;
          return expand(body, depth + 1);
        }
      }
    }
    return map(expr, (child) => expand(child, depth + 1));
  }
  const resolved = expand(e);
  if (visits <= 12000) refine(env, resolved, positive);
}
export function refine(
  env: Facts,
  e: Expr,
  positive: boolean,
  depth = 0,
): void {
  if (depth > 64) return;
  e = fieldPathsAsNames(e);
  if (e.kind === "literal" && typeof e.value === "boolean") {
    if (e.value !== positive) markInfeasible(env);
    return;
  }
  if (e.kind === "name") {
    const old = env.get(e.name);
    if (old?.kind === "boolean" && old.value !== null && old.value !== positive)
      markInfeasible(env);
    const predicate = env.get(e.name)?.predicate;
    if (
      predicate?.bindings.every(([name, value]) =>
        value?.bindingId
          ? env.get(name)?.bindingId === value.bindingId
          : env.get(name) === value,
      )
    )
      refine(env, predicate.expression, positive, depth + 1);
    env.set(e.name, {
      kind: "boolean",
      value: positive,
      ...(env.get(e.name)?.bindingId
        ? { bindingId: env.get(e.name)!.bindingId }
        : {}),
      ...(env.get(e.name)?.assumptions
        ? { assumptions: env.get(e.name)!.assumptions }
        : {}),
    });
    return;
  }
  if (e.kind === "unary" && e.op === "!") {
    refine(env, e.expr, !positive, depth + 1);
    return;
  }
  if (e.kind !== "binary") return;
  if (
    (integerConstant(e.left) !== null || e.left.kind === "literal") &&
    e.right.kind === "name"
  ) {
    const reverse: Record<string, string> = {
      ">": "<",
      ">=": "<=",
      "<": ">",
      "<=": ">=",
    };
    refine(
      env,
      { ...e, left: e.right, right: e.left, op: reverse[e.op] ?? e.op },
      positive,
      depth + 1,
    );
    return;
  }
  if ((e.op === "&&" && positive) || (e.op === "||" && !positive)) {
    refine(env, e.left, positive, depth + 1);
    refine(env, e.right, positive, depth + 1);
    return;
  }
  if ((e.op === "||" && positive) || (e.op === "&&" && !positive)) {
    const a = new Map(env),
      b = new Map(env);
    refine(a, e.left, positive, depth + 1);
    refine(b, e.right, positive, depth + 1);
    const paths = [a, b].filter(feasible);
    if (!paths.length) markInfeasible(env);
    else {
      const joined = joinFacts(paths);
      env.clear();
      for (const [name, value] of joined) env.set(name, value);
    }
    return;
  }
  if (
    e.left.kind === "name" &&
    e.right.kind === "literal" &&
    typeof e.right.value === "boolean" &&
    ["==", "!="].includes(e.op)
  ) {
    const equal = e.op === "==" ? positive : !positive;
    refine(env, e.left, equal ? e.right.value : !e.right.value, depth + 1);
    return;
  }
  const n = integerConstant(e.right);
  if (e.left.kind !== "name" || n === null) {
    const a = affine(e.left),
      b = affine(e.right);
    if (!a || !b || !["<", "<=", ">", ">=", "==", "!="].includes(e.op)) return;
    const terms = new Map(a.terms);
    for (const [name, factor] of b.terms)
      terms.set(name, (terms.get(name) ?? 0n) - factor);
    const pair = unitDifference(terms);
    if (pair) {
      refineRelation(env, pair, b.constant - a.constant, e.op, positive);
      return;
    }
    const variables = [...terms].filter(([, factor]) => factor !== 0n);
    if (variables.length > 1) {
      const [min, max] = comparedRange(b.constant - a.constant, e.op, positive);
      if (min !== null || max !== null) relateLinear(env, terms, min, max);
      return;
    }
    if (variables.length !== 1) return;
    const [name, signedFactor] = variables[0]!;
    let factor = signedFactor,
      bound = b.constant - a.constant,
      op = e.op;
    if (factor < 0n) {
      factor = -factor;
      bound = -bound;
      op = (
        {
          "<": ">",
          "<=": ">=",
          ">": "<",
          ">=": "<=",
          "==": "==",
          "!=": "!=",
        } as Record<string, string>
      )[op]!;
    }
    if (!positive)
      op = (
        {
          "<": ">=",
          "<=": ">",
          ">": "<=",
          ">=": "<",
          "==": "!=",
          "!=": "==",
        } as Record<string, string>
      )[op]!;
    const floor = bound / factor - (bound % factor < 0n ? 1n : 0n);
    const ceil = bound / factor + (bound % factor > 0n ? 1n : 0n);
    if (["==", "!="].includes(op) && bound % factor !== 0n) {
      if (op === "==") markInfeasible(env);
      return;
    }
    const value =
      op === "<"
        ? ceil - 1n
        : op === "<="
          ? floor
          : op === ">"
            ? floor + 1n
            : op === ">="
              ? ceil
              : bound / factor;
    const relation = ["<", "<="].includes(op)
      ? "<="
      : [">", ">="].includes(op)
        ? ">="
        : op;
    refine(
      env,
      {
        ...e,
        left: { kind: "name", name, span: e.span },
        right: { kind: "literal", value, span: e.span },
        op: relation,
      },
      true,
      depth + 1,
    );
    return;
  }
  const old = env.get(e.left.name);
  if (old?.kind !== "integer") return;
  const inverse: Record<string, string> = {
    ">": "<=",
    ">=": "<",
    "<": ">=",
    "<=": ">",
    "==": "!=",
    "!=": "==",
  };
  const op = positive ? e.op : inverse[e.op];
  let min = old.min,
    max = old.max;
  if (op === ">" || op === ">=")
    min =
      min === null
        ? n + (op === ">" ? 1n : 0n)
        : min > n + (op === ">" ? 1n : 0n)
          ? min
          : n + (op === ">" ? 1n : 0n);
  if (op === "<" || op === "<=")
    max =
      max === null
        ? n - (op === "<" ? 1n : 0n)
        : max < n - (op === "<" ? 1n : 0n)
          ? max
          : n - (op === "<" ? 1n : 0n);
  if (op === "==") {
    min = min === null || min < n ? n : min;
    max = max === null || max > n ? n : max;
  }
  // An interval cannot represent an interior hole, but can exclude either
  // endpoint exactly (including the single-value/infeasible case).
  if (op === "!=") {
    if (min === n) min = n + 1n;
    if (max === n) max = n - 1n;
  }
  env.set(e.left.name, {
    ...old,
    kind: "integer",
    min,
    max,
    ...(op === "!="
      ? { excluded: [...new Set([...(old.excluded ?? []), n])].slice(0, 32) }
      : {}),
  });
}
/** `x - y op bound` (as in `n <= c.max`), recorded as a relation between
 * the two values. */
function refineRelation(
  env: Facts,
  [x, y]: [string, string],
  bound: bigint,
  written: string,
  positive: boolean,
): void {
  const [min, max] = comparedRange(bound, written, positive);
  if (min !== null || max !== null) relate(env, x, y, min, max);
}
/** The range of `value` where `value op bound` holds (or fails, when not
 * `positive`); null where unbounded. */
function comparedRange(
  bound: bigint,
  written: string,
  positive: boolean,
): [bigint | null, bigint | null] {
  const negated: Record<string, string> = {
    "<": ">=",
    "<=": ">",
    ">": "<=",
    ">=": "<",
    "==": "!=",
    "!=": "==",
  };
  const op = positive ? written : negated[written];
  const min =
      op === ">" ? bound + 1n : op === ">=" || op === "==" ? bound : null,
    max = op === "<" ? bound - 1n : op === "<=" || op === "==" ? bound : null;
  return [min, max];
}
