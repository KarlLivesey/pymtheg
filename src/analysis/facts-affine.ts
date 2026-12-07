// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import { fieldPathsAsNames, type Facts } from "./facts-core.js";
import {
  linearRange,
  relate,
  relateLinear,
  relationRange,
  unitDifference,
} from "./facts-relations.js";
export type Affine = { constant: bigint; terms: Map<string, bigint> };
export function affine(
  e: Expr,
  substitute?: (expression: Expr) => Affine | null | undefined,
): Affine | null {
  const substituted = substitute?.(e);
  if (substituted !== undefined) return substituted;
  if (e.kind === "literal" && typeof e.value === "bigint")
    return { constant: e.value, terms: new Map() };
  if (e.kind === "name")
    return { constant: 0n, terms: new Map([[e.name, 1n]]) };
  if (e.kind === "unary" && e.op === "-") {
    const a = affine(e.expr, substitute);
    return a
      ? {
          constant: -a.constant,
          terms: new Map([...a.terms].map(([k, v]) => [k, -v])),
        }
      : null;
  }
  if (e.kind === "binary" && ["+", "-"].includes(e.op)) {
    const a = affine(e.left, substitute),
      b = affine(e.right, substitute);
    if (!a || !b) return null;
    const sign = e.op === "+" ? 1n : -1n,
      terms = new Map(a.terms);
    for (const [key, v] of b.terms)
      terms.set(key, (terms.get(key) ?? 0n) + sign * v);
    return { constant: a.constant + sign * b.constant, terms };
  }
  if (e.kind === "binary" && e.op === "*") {
    const a = affine(e.left, substitute),
      b = affine(e.right, substitute);
    if (!a || !b) return null;
    const constant = [...a.terms.values()].every((n) => n === 0n)
      ? a
      : [...b.terms.values()].every((n) => n === 0n)
        ? b
        : null;
    if (!constant) return null;
    const variable = constant === a ? b : a;
    return {
      constant: constant.constant * variable.constant,
      terms: new Map(
        [...variable.terms].map(([name, factor]) => [
          name,
          factor * constant.constant,
        ]),
      ),
    };
  }
  return null;
}
/** Constants use the same integer expression semantics as fact comparison. */
export function integerConstant(e: Expr): bigint | null {
  const value = affine(e);
  return value && [...value.terms.values()].every((n) => n === 0n)
    ? value.constant
    : null;
}
/**
 * What is known of `left - right`: from each value's own range, narrowed by
 * a recorded relation when the difference is `x - y` plus a constant. Field
 * paths (`c.max`) are values like names.
 */
export function difference(
  left: Expr,
  right: Expr,
  env: Facts,
): { min: bigint | null; max: bigint | null } | null {
  const a = affine(fieldPathsAsNames(left)),
    b = affine(fieldPathsAsNames(right));
  if (!a || !b) return null;
  const terms = new Map(a.terms);
  for (const [k, v] of b.terms) terms.set(k, (terms.get(k) ?? 0n) - v);
  const offset = a.constant - b.constant;
  let min: bigint | null = offset,
    max: bigint | null = min,
    ranged = true;
  for (const [name, factor] of terms) {
    if (!factor) continue;
    const range = env.get(name);
    if (range?.kind !== "integer") {
      ranged = false;
      break;
    }
    const low = factor > 0 ? range.min : range.max,
      high = factor > 0 ? range.max : range.min;
    min = min !== null && low !== null ? min + factor * low : null;
    max = max !== null && high !== null ? max + factor * high : null;
  }
  const pair = unitDifference(terms);
  const related = pair ? relationRange(env, ...pair) : linearRange(env, terms);
  if (!related) return ranged ? { min, max } : null;
  const low = related.min === null ? null : related.min + offset,
    high = related.max === null ? null : related.max + offset;
  if (!ranged) return { min: low, max: high };
  return {
    min: min === null ? low : low === null || low < min ? min : low,
    max: max === null ? high : high === null || high > max ? max : high,
  };
}
/**
 * `v = e` where `e` is a sum of other values (`let end = h + n`): `v - e` is
 * its constant, and `v` stands against each value of `e` as `e` does
 * (`end - h` is `n`, at least 0), so later guards and positions over `v`
 * combine with what is known of `e`. Nothing is recorded when `e` reads `v`.
 */
export function relateDefinition(env: Facts, name: string, e: Expr): void {
  const value = affine(fieldPathsAsNames(e));
  if (!value) return;
  const paths = [...value.terms]
    .filter(([, factor]) => factor !== 0n)
    .map(([path]) => path);
  if (
    !paths.length ||
    paths.some((path) => path === name || path.startsWith(`${name}.`))
  )
    return;
  for (const path of paths) {
    const range = difference(
      e,
      { kind: "name", name: path, span: e.span },
      env,
    );
    if (range && (range.min !== null || range.max !== null))
      relate(env, name, path, range.min, range.max);
  }
  if (paths.length > 1)
    relateLinear(
      env,
      new Map([
        [name, 1n],
        ...[...value.terms].map(([path, factor]): [string, bigint] => [
          path,
          -factor,
        ]),
      ]),
      value.constant,
      value.constant,
    );
}
