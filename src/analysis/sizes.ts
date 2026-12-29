// SPDX-License-Identifier: MIT
/** What is known of how large values are, from where they come. */
import type { Callable, Expr } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import {
  fieldPathType,
  primitive,
  type ProjectIR,
  type Type,
} from "../semantic/core-types.js";
import {
  add,
  constant,
  multiply,
  type Cost,
  type Place,
  type Size,
} from "./cost-terms.js";

export type Known =
  /** Just what somebody else has: an input, or what came back of a call. */
  | { kind: "held"; size: Size }
  /** A number, or a list, map, set or text with so much in it, at most. */
  | { kind: "sized"; cost: Cost }
  /** Each field by itself; `rest` for one that is not among them. */
  | { kind: "record"; fields: ReadonlyMap<string, Known>; rest: Known }
  | { kind: "nothing"; reason: string };
/** What the names in scope stand for. */
export type Scope = Map<string, Known>;

export const held = (of: Place, path: readonly string[] = []): Known => ({
  kind: "held",
  size: { of, path },
});
export const sized = (cost: Cost): Known => ({ kind: "sized", cost });
export const nothing = (reason: string): Known => ({ kind: "nothing", reason });

export const inputsOf = ({ params }: Callable): Scope =>
  new Map(params.map((param) => [param.name, held(param)]));

export function fieldOf(value: Known, name: string): Known {
  switch (value.kind) {
    case "held":
      return held(value.size.of, [...value.size.path, name]);
    case "record":
      return value.fields.get(name) ?? fieldOf(value.rest, name);
    case "sized":
      return nothing("dependent size");
    case "nothing":
      return value;
  }
}
export const pathOf = (value: Known, path: readonly string[]): Known =>
  path.reduce(fieldOf, value);

export function sizeOf(value: Known): Cost {
  switch (value.kind) {
    case "held":
      return { kind: "variable", size: value.size };
    case "sized":
      return value.cost;
    case "record":
      return { kind: "unknown", reason: "a record has no size" };
    case "nothing":
      return { kind: "unknown", reason: value.reason };
  }
}

/** A value of which the sizes at some paths are known; else what `rest` is. */
export function withSizes(
  sizes: readonly { path: readonly string[]; cost: Cost }[],
  rest: Known,
): Known {
  const own = sizes.find(({ path }) => !path.length);
  if (own) return sized(own.cost);
  const names = new Set(sizes.map(({ path }) => path[0]!));
  if (!names.size) return rest;
  return {
    kind: "record",
    fields: new Map(
      [...names].map((name) => [
        name,
        withSizes(
          sizes.flatMap(({ path: [first, ...path], cost }) =>
            first === name ? { path, cost } : [],
          ),
          fieldOf(rest, name),
        ),
      ]),
    ),
    rest,
  };
}

/** By which word a value of this type says how much is in it. */
const sizeWord = (type: Type | undefined) =>
  type?.kind === "list"
    ? "count"
    : type?.kind === "map" || type?.kind === "set"
      ? "size"
      : type?.kind === "primitive" && type.name === "String"
        ? "length"
        : undefined;

/** Worked out field by field: in `p.items.count` the fields share one place in
 * the text, and what is recorded there is only the type of the whole. */
export function typeOf(ir: ProjectIR, e: Expr): Type | undefined {
  if (e.kind !== "field") return ir.info.get(nodeKey(e.span))?.type;
  const base = typeOf(ir, e.base);
  return e.name === sizeWord(base)
    ? primitive("Nat")
    : fieldPathType(ir, base, [e.name]);
}
/** Of two texts the smaller one, by their order, can be the longer one. */
export const isNumber = (type: Type | undefined) =>
  type?.kind === "primitive" && ["Nat", "Int", "Duration"].includes(type.name);
/** Whether `bound` on such a value says how large it is, as a run takes it: a
 * number, or how much is in a list, a map or a set. Not how long a text is. */
export const isBoundable = (type: Type | undefined): boolean =>
  type?.kind === "result" ? isBoundable(type.ok) : sizeWord(type) !== "length";

export function valueOf(ir: ProjectIR, e: Expr, scope: Scope): Known {
  const value = (part: Expr) => valueOf(ir, part, scope);
  switch (e.kind) {
    case "name":
      return scope.get(e.name) ?? nothing(`${e.name} is not known here`);
    case "field": {
      const type = typeOf(ir, e.base);
      if (!type) return nothing("dependent size");
      const base = value(e.base);
      return e.name === sizeWord(type)
        ? sized(sizeOf(base))
        : fieldOf(base, e.name);
    }
    case "list":
      return sized(constant(BigInt(e.items.length)));
    case "literal":
      return typeof e.value === "bigint" && e.value >= 0n
        ? sized(constant(e.value, e.duration))
        : nothing("not a nonnegative integer");
    case "record":
      return {
        kind: "record",
        fields: new Map(e.fields.map((f) => [f.name, value(f.value)])),
        rest: e.base ? value(e.base) : nothing("dependent size"),
      };
    case "binary":
      return e.op === "+" || e.op === "*"
        ? sized(
            (e.op === "+" ? add : multiply)(
              sizeOf(value(e.left)),
              sizeOf(value(e.right)),
            ),
          )
        : nothing("unsupported size expression");
    default:
      return nothing(
        e.kind === "unknown" ? e.reason : "unsupported size expression",
      );
  }
}
