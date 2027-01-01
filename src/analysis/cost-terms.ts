// SPDX-License-Identifier: MIT
/** Amounts of work as terms over the sizes of a declaration's inputs. */
import type { Place } from "../semantic/core-types.js";

/** A size by whose it is and by which path of fields one comes to it, never by
 * a text alone: the same name can stand for something else elsewhere. */
export interface Size {
  of: Place;
  path: readonly string[];
}
/** For people: "p.count". Two that are not the same can be shown alike. */
export const shownSize = ({ of, path }: Size) => [of.name, ...path].join(".");
export const sizeKey = ({ of: { name, span }, path }: Size) =>
  JSON.stringify([span.file, span.start, span.end, name, ...path]);
/** What a size is at least, and at most where something says it. */
export interface Ends {
  size: Size;
  least: bigint;
  most?: bigint;
}
/** By the keys of the sizes. */
export type Bounds = ReadonlyMap<string, Ends>;
export type Cost =
  /** `ms`: a time as the design states one, and no count of something. */
  | { kind: "constant"; value: bigint; ms?: true }
  | { kind: "variable"; size: Size }
  /** `isWrong`: for a fault in what it is of. */
  | { kind: "unknown"; reason: string; isWrong?: true }
  | { kind: "add" | "multiply" | "maximum"; terms: Cost[] };
export const constant = (value: bigint, isTime = false): Cost => ({
  kind: "constant",
  value,
  ...(isTime && { ms: true }),
});
const isTime = (c: Cost | undefined) => c?.kind === "constant" && !!c.ms;
export const zero = constant(0n);
/** A cost as text; `constantText` writes its numbers (durations for time).
 * In a product only one part is a time, and the others say how often. */
export function show(
  c: Cost,
  constantText: (value: bigint) => string = String,
  isInProduct = false,
): string {
  const inner = (t: Cost) =>
    show(t, constantText, isInProduct || c.kind === "multiply");
  switch (c.kind) {
    case "constant":
      return isInProduct && !c.ms ? String(c.value) : constantText(c.value);
    case "variable":
      return shownSize(c.size);
    case "unknown":
      return `unknown(${c.reason})`;
    case "add":
      return c.terms.map(inner).join(" + ");
    case "multiply":
      return c.terms
        .map((t) => (t.kind === "add" ? `(${inner(t)})` : inner(t)))
        .join(" * ");
    case "maximum":
      return `max(${c.terms.map(inner).join(", ")})`;
  }
}
export function multiply(...values: Cost[]): Cost {
  const terms: Cost[] = [];
  let factor = 1n,
    time = false;
  for (const v of values) {
    const a = v.kind === "multiply" ? v.terms : [v];
    for (const t of a)
      if (t.kind === "constant") {
        factor *= t.value;
        time ||= isTime(t);
      } else terms.push(t);
  }
  if (factor === 0n) return zero;
  if (factor !== 1n || time || !terms.length)
    terms.unshift(constant(factor, time));
  if (terms.length > 256)
    return { kind: "unknown", reason: "expression size limit" };
  return terms.length === 1 ? terms[0]! : { kind: "multiply", terms };
}
/** Of two numbers of one kind. */
const sum = (a: Cost, b: Cost) =>
  constant(evaluate(a)! + evaluate(b)!, isTime(a) || isTime(b));
export function add(...values: Cost[]): Cost {
  const groups = new Map<string, { term: Cost; factor: Cost }>();
  let total = zero;
  for (const v of values)
    for (const t of v.kind === "add" ? v.terms : [v]) {
      if (t.kind === "constant") {
        total = sum(total, t);
        continue;
      }
      let factor = constant(1n);
      let term: Cost = t;
      if (t.kind === "multiply" && t.terms[0]?.kind === "constant") {
        factor = t.terms[0];
        term =
          t.terms.length === 2
            ? t.terms[1]!
            : { kind: "multiply", terms: t.terms.slice(1) };
      }
      const key = costKey(term),
        g = groups.get(key);
      if (g) g.factor = sum(g.factor, factor);
      else groups.set(key, { term, factor });
    }
  const terms: Cost[] = [];
  if (evaluate(total)) terms.push(total);
  for (const { term, factor } of groups.values())
    terms.push(multiply(factor, term));
  if (terms.length > 256)
    return { kind: "unknown", reason: "expression size limit" };
  return !terms.length
    ? zero
    : terms.length === 1
      ? terms[0]!
      : { kind: "add", terms };
}
export function maximum(...values: Cost[]): Cost {
  const unique = new Map<string, Cost>();
  for (const v of values)
    for (const t of v.kind === "maximum" ? v.terms : [v])
      unique.set(costKey(t), t);
  const terms = [...unique.values()];
  if (terms.every((t) => t.kind === "constant"))
    return constant(
      terms.reduce(
        (n, t) => (t.kind === "constant" && t.value > n ? t.value : n),
        0n,
      ),
      terms.some(isTime),
    );
  return terms.length === 1 ? terms[0]! : { kind: "maximum", terms };
}
/** Each reason why it is not known. */
export function unknownsIn(c: Cost): Extract<Cost, { kind: "unknown" }>[] {
  return c.kind === "unknown"
    ? [c]
    : "terms" in c
      ? c.terms.flatMap(unknownsIn)
      : [];
}
export function evaluate(c: Cost, bounds: Bounds = new Map()): bigint | null {
  switch (c.kind) {
    case "constant":
      return c.value;
    case "variable":
      return bounds.get(sizeKey(c.size))?.most ?? null;
    case "unknown":
      return null;
    default: {
      const v = c.terms.map((t) => evaluate(t, bounds));
      if (v.some((x) => x === null)) return null;
      const ns = v as bigint[];
      return c.kind === "add"
        ? ns.reduce((a, b) => a + b, 0n)
        : c.kind === "multiply"
          ? ns.reduce((a, b) => a * b, 1n)
          : ns.reduce((a, b) => (a > b ? a : b), 0n);
    }
  }
}
/** The same for two amounts that are the same, and for no others. */
const costKey = (c: Cost): string =>
  c.kind === "variable"
    ? sizeKey(c.size)
    : "terms" in c
      ? `${c.kind}(${c.terms.map(costKey).join()})`
      : show(c);
/** Whether something it is of has a fault. */
export const restsOnWrong = (c: Cost): boolean =>
  c.kind === "unknown"
    ? !!c.isWrong
    : "terms" in c && c.terms.some(restsOnWrong);
/** The sizes in it, by their keys. */
export const sizesIn = (c: Cost): Map<string, Size> =>
  c.kind === "variable"
    ? new Map([[sizeKey(c.size), c.size]])
    : new Map("terms" in c ? c.terms.flatMap((t) => [...sizesIn(t)]) : []);
export const containsUnknown = (c: Cost): boolean =>
  c.kind === "unknown" || ("terms" in c && c.terms.some(containsUnknown));
