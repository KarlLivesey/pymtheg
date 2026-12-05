// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import type { Facts } from "./facts-core.js";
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
export function difference(
  left: Expr,
  right: Expr,
  env: Facts,
): { min: bigint | null; max: bigint | null } | null {
  const a = affine(left),
    b = affine(right);
  if (!a || !b) return null;
  const terms = new Map(a.terms);
  for (const [k, v] of b.terms) terms.set(k, (terms.get(k) ?? 0n) - v);
  let min: bigint | null = a.constant - b.constant,
    max: bigint | null = min;
  for (const [name, factor] of terms) {
    if (!factor) continue;
    const range = env.get(name);
    if (range?.kind !== "integer") return null;
    const low = factor > 0 ? range.min : range.max,
      high = factor > 0 ? range.max : range.min;
    min = min !== null && low !== null ? min + factor * low : null;
    max = max !== null && high !== null ? max + factor * high : null;
  }
  return { min, max };
}
