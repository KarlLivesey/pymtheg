// SPDX-License-Identifier: MIT
/** What a flow says of its own inputs: between which ends each is, and which
 * of them can be given together. */
import { nodeKey, type Callable, type Expr } from "../language/ast.js";
import { formatDuration } from "../language/lexer.js";
import type { ProjectIR } from "../semantic/core.js";
import { fieldPathType, samePlace } from "../semantic/core-types.js";
import {
  shownSize,
  sizeKey,
  sizesIn,
  type Bounds,
  type Cost,
  type Ends,
  type Size,
} from "./cost-terms.js";
import { initialFacts, truth, type Fact, type Facts } from "./facts.js";
import { isBoundable, sizeWord } from "./sizes.js";

/** The smallest and the largest value of each input a budget may assume:
 * `bound p <= N`, and `requires p <= N` (or `p < N`, `p > N`, `p == N`, or the
 * mirrored form, also inside `&&`) on a Nat or Duration parameter, a
 * precondition every caller must establish. */
export function inputBounds(ir: ProjectIR, d: Callable): Bounds {
  const bounds = new Map<string, Ends>();
  const endsOf = (size: Size): Ends => {
    const key = sizeKey(size),
      ends = bounds.get(key) ?? { size, least: 0n };
    bounds.set(key, ends);
    return ends;
  };
  const atMost = (size: Size, most: bigint) => {
    const ends = endsOf(size);
    if (ends.most === undefined || most < ends.most) ends.most = most;
  };
  const atLeast = (size: Size, least: bigint) => {
    const ends = endsOf(size);
    if (least > ends.least) ends.least = least;
  };
  const input = (name: string) => d.params.find((p) => p.name === name);
  for (const [name, most] of Object.entries(d.meta.bounds)) {
    const [root, ...path] = name.split("."),
      of = input(root!);
    if (!of) continue;
    const type = fieldPathType(ir, ir.types.get(nodeKey(of.type.span)), path);
    if (isBoundable(type)) atMost({ of, path }, most);
  }
  const limit = (e: Expr): void => {
    if (e.kind !== "binary") return;
    if (e.op === "&&") {
      limit(e.left);
      limit(e.right);
      return;
    }
    const [name, value, op] =
      e.left.kind === "name" && e.right.kind === "literal"
        ? [e.left.name, e.right.value, e.op]
        : e.right.kind === "name" && e.left.kind === "literal"
          ? [e.right.name, e.left.value, mirrored[e.op] ?? ""]
          : [null, null, ""];
    const of = name === null ? undefined : input(name);
    if (!of || !["Nat", "Duration"].includes(of.type.name)) return;
    if (typeof value !== "bigint") return;
    const size = { of, path: [] },
      most = op === "<" ? value - 1n : value;
    if (["<=", "<", "=="].includes(op) && most >= 0n) atMost(size, most);
    if (op === ">=" || op === "==") atLeast(size, value);
    if (op === ">") atLeast(size, value + 1n);
  };
  d.meta.requires.forEach(limit);
  return bounds;
}
const mirrored: Partial<Record<string, string>> = {
  ">=": "<=",
  ">": "<",
  "<=": ">=",
  "<": ">",
  "==": "==",
};
/** Whether every condition of `d` holds for these sizes: whatever the other
 * inputs are, or where all of those are at their least, or at their most. One
 * that cannot be worked out does not hold. */
export function allowedInputs(
  ir: ProjectIR,
  d: Callable,
  bounds: Bounds,
  costs: readonly Cost[],
): (inputs: Readonly<Record<string, bigint>>) => boolean {
  const sizes = new Map(costs.flatMap((cost) => [...sizesIn(cost)]));
  /** As a condition reads it: a list by its count. */
  const read = (size: Size) => {
    const word = sizeWord(typeOfInput(ir, d, size));
    return word ? `${shownSize(size)}.${word}` : shownSize(size);
  };
  // The conditions are asked here, and nothing is taken from them.
  const others = initialFacts({ ...d, meta: { ...d.meta, requires: [] } }, ir);
  for (const { size, least, most } of bounds.values()) {
    const known = others.get(read(size)),
      { min, max } = known?.kind === "integer" ? known : { min: 0n, max: null };
    others.set(read(size), {
      kind: "integer",
      min: min !== null && min > least ? min : least,
      max:
        max === null || (most !== undefined && most < max)
          ? (most ?? null)
          : max,
    });
  }
  // `requires ready` says itself what it has to be.
  const isGiven = (e: Expr, value = true): void => {
    if (e.kind === "binary" && e.op === "&&" && value) {
      isGiven(e.left);
      isGiven(e.right);
    } else if (e.kind === "unary" && e.op === "!") isGiven(e.expr, !value);
    else if (e.kind === "name" && others.get(e.name)?.kind === "boolean")
      others.set(e.name, { kind: "boolean", value });
  };
  for (const one of d.meta.requires) isGiven(one);
  return (inputs) => {
    const given = Object.entries(inputs);
    // Without an input there is nothing that could not be given.
    if (!given.length) return true;
    const exactly = (value: bigint): Fact => ({
      kind: "integer",
      min: value,
      max: value,
    });
    const chosen: Facts = new Map();
    for (const [key, value] of given) {
      const size = sizes.get(key)!,
        name = read(size),
        known = others.get(name);
      // Of a field of a generic record the facts leave the range out: another
      // flow can hand one over that is not within it.
      const type = typeOfInput(ir, d, size),
        range = type?.kind === "primitive" ? type.range : undefined;
      if (range && (value < range.min || value > range.max)) return false;
      if (
        known?.kind === "integer" &&
        ((known.min ?? value) > value || (known.max ?? value) < value)
      )
        return false;
      chosen.set(name, exactly(value));
    }
    const atEnd = (end: "min" | "max") =>
      [...others].map(([name, known]): [string, Fact] => {
        const value = known.kind === "integer" ? known[end] : null;
        return [name, value === null ? known : exactly(value)];
      });
    return [[...others], atEnd("min"), atEnd("max")].some((rest) => {
      const env = new Map([...rest, ...chosen]);
      return d.meta.requires.every((one) => truth(ir, one, env) === true);
    });
  };
}
/** What is given, as a design writes it: a time with its unit. */
export function shownInputs(
  ir: ProjectIR,
  d: Callable,
  given: Readonly<Record<string, bigint>>,
  costs: readonly Cost[],
): { name: string; value: string }[] {
  const sizes = new Map(costs.flatMap((cost) => [...sizesIn(cost)]));
  return [...sizes].flatMap(([key, size]) => {
    const type = typeOfInput(ir, d, size),
      value = given[key];
    if (value === undefined) return [];
    const isTime = type?.kind === "primitive" && type.name === "Duration";
    return {
      name: shownSize(size),
      value: isTime ? formatDuration(value) : String(value),
    };
  });
}
/** The type of an input, or of a field of one. */
function typeOfInput(ir: ProjectIR, d: Callable, { of, path }: Size) {
  const input = d.params.find((p) => samePlace(p, of));
  return (
    input && fieldPathType(ir, ir.types.get(nodeKey(input.type.span)), path)
  );
}
/** The most that the type of an input, or of a field of one, lets it be. */
export function mostOfType(
  ir: ProjectIR,
  d: Callable,
  size: Size,
): string | undefined {
  const type = typeOfInput(ir, d, size);
  return type?.kind === "primitive" ? type.range?.max.toString() : undefined;
}
