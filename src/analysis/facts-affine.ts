// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import {
  fieldPathsAsNames,
  unknown,
  type Fact,
  type Facts,
} from "./facts-core.js";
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
type Range = { min: bigint | null; max: bigint | null };
/** `left - right` as an affine combination, field paths read as names. */
function differenceTerms(left: Expr, right: Expr): Affine | null {
  const a = affine(fieldPathsAsNames(left)),
    b = affine(fieldPathsAsNames(right));
  if (!a || !b) return null;
  const terms = new Map(a.terms);
  for (const [k, v] of b.terms) terms.set(k, (terms.get(k) ?? 0n) - v);
  for (const [k, v] of terms) if (!v) terms.delete(k);
  return { constant: a.constant - b.constant, terms };
}
export function difference(left: Expr, right: Expr, env: Facts): Range | null {
  const d = differenceTerms(left, right);
  if (!d) return null;
  let min: bigint | null = d.constant,
    max: bigint | null = min,
    intervals = true;
  for (const [name, factor] of d.terms) {
    const range = env.get(name);
    if (range?.kind !== "integer") {
      intervals = false;
      break;
    }
    const low = factor > 0 ? range.min : range.max,
      high = factor > 0 ? range.max : range.min;
    min = min !== null && low !== null ? min + factor * low : null;
    max = max !== null && high !== null ? max + factor * high : null;
  }
  const related = relationRange(env, d.terms);
  if (!related) return intervals ? { min, max } : null;
  const low = related.min !== null ? d.constant + related.min : null,
    high = related.max !== null ? d.constant + related.max : null;
  if (!intervals) return { min: low, max: high };
  return {
    min: min === null || (low !== null && low > min) ? low : min,
    max: max === null || (high !== null && high < max) ? high : max,
  };
}
/**
 * Relations between several values, such as `i < xs.count` from a guard:
 * the range of a combination of terms, kept under a key naming them. Each
 * holds only while every term, and the value a field path starts from, is
 * the binding it was recorded with: an assignment, a loop's unknown values
 * or a join replaces them, and the relation lapses.
 */
const relationKey = (terms: Map<string, bigint>): string =>
  "relation " +
  [...terms]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, factor]) => `${factor}*${name}`)
    .join(" + ");
/** The terms a relation's validity depends on: each and its root value. */
const watched = (terms: Map<string, bigint>): string[] => [
  ...new Set([...terms.keys()].flatMap((name) => [name, name.split(".")[0]!])),
];
/** Terms with the first (by name) factor positive, and whether negated. */
function canonical(terms: Map<string, bigint>) {
  const first = [...terms].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))[0];
  const negated = !!first && first[1] < 0n;
  return {
    negated,
    terms: negated
      ? new Map([...terms].map(([k, v]) => [k, -v] as [string, bigint]))
      : terms,
  };
}
function relationRange(env: Facts, terms: Map<string, bigint>): Range | null {
  if (terms.size < 2) return null;
  const c = canonical(terms),
    known = env.get(relationKey(c.terms));
  if (
    known?.kind !== "integer" ||
    !known.relation?.every(([name, value]) => env.get(name) === value)
  )
    return null;
  return c.negated
    ? {
        min: known.max === null ? null : -known.max,
        max: known.min === null ? null : -known.min,
      }
    : { min: known.min, max: known.max };
}
/** Record that `left - right` lies in `range`, when it relates several values. */
export function relate(
  env: Facts,
  left: Expr,
  right: Expr,
  range: Range,
): void {
  const d = differenceTerms(left, right);
  if (!d || d.terms.size < 2) return;
  const c = canonical(d.terms);
  // The combination's own range: the difference less its constant.
  let min = range.min !== null ? range.min - d.constant : null,
    max = range.max !== null ? range.max - d.constant : null;
  if (c.negated)
    [min, max] = [max === null ? null : -max, min === null ? null : -min];
  const old = relationRange(env, c.terms);
  if (old) {
    if (old.min !== null && (min === null || old.min > min)) min = old.min;
    if (old.max !== null && (max === null || old.max < max)) max = old.max;
  }
  // A value shared by several names (the plain unknown) gets its own
  // binding, so that a later unknown does not revive the relation.
  for (const name of watched(c.terms))
    if (env.get(name) === unknown) env.set(name, { ...unknown });
  const relation: Fact = {
    kind: "integer",
    min,
    max,
    relation: watched(c.terms).map((name) => [name, env.get(name)]),
  };
  env.set(relationKey(c.terms), relation);
}
