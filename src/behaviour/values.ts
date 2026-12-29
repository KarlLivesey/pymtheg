// SPDX-License-Identifier: MIT
import {
  binary,
  DivisionByZero,
  unary,
  type Scalar,
} from "../shared/operators.js";
import {
  declaredResultBound,
  nodeKey,
  wildcard,
  type Arg,
  type Callable,
  type Expr,
} from "../language/ast.js";
import {
  fieldPathType,
  isOutcomeName,
  type ProjectIR,
  type Type,
} from "../semantic/core-types.js";
import { valueKey } from "./value-identity.js";
import { FlowUnsupported } from "./flow-program.js";
import { isMap, mapCall } from "./map-values.js";
import { isSet, setCall } from "./set-values.js";
import { OutOfRange, stringCall } from "./string-values.js";
export type Value =
  | Scalar
  | Value[]
  | { tag: string; value: Value | null }
  | { record: string; fields: Record<string, Value> }
  /** Built-in Map: entries sorted by key (see map-values.ts). */
  | { map: [Value, Value][] }
  /** Built-in Set: distinct elements in key order (see set-values.ts). */
  | { set: Value[] }
  | { resource: string };
/** The value at a field path (`["max"]` of `c`) in a record value, or
 * undefined when a step is not a record field. */
export function fieldValue(
  value: Value | undefined,
  fields: readonly string[],
): Value | undefined {
  let at = value;
  for (const field of fields)
    at =
      at && typeof at === "object" && "fields" in at
        ? at.fields[field]
        : undefined;
  return at;
}
/** A parameter bound limits an integer itself or a collection's cardinality. */
export function exceedsBound(
  value: Value | undefined,
  limit: bigint,
  type: Type | undefined,
): boolean {
  if (value === undefined) return false;
  if (
    value &&
    typeof value === "object" &&
    "tag" in value &&
    value.tag === "Ok"
  ) {
    if (type?.kind === "result")
      return exceedsBound(value.value, limit, type.ok);
    // A generic caller can forward T without revealing whether Ok belongs
    // to Result or a user-defined choice. Refuse only if it matters.
    if (type?.kind === "param" && exceedsBound(value.value, limit, type))
      throw new FlowUnsupported(
        `Cannot check bound ${limit} on Ok without the concrete type of ${type.name}`,
      );
  }
  if (typeof value === "bigint") return value > limit;
  if (Array.isArray(value)) return value.length > limit;
  if (isMap(value)) return value.map.length > limit;
  if (isSet(value)) return value.set.length > limit;
  return false;
}
/** Check argument bounds before evaluating a rule or starting a call. */
export function argumentBoundError(
  ir: ProjectIR,
  d: Callable,
  args: readonly Arg[],
  env: Environment,
): string | undefined {
  for (const [path, limit] of Object.entries(d.meta.bounds)) {
    if (path === "result" && declaredResultBound(d) !== undefined) continue;
    const [root, ...fields] = path.split(".");
    const value = fieldValue(env[root!], fields);
    // Only tagged values need the declared type to distinguish Result.Ok.
    let type: Type | undefined;
    if (value && typeof value === "object" && "tag" in value) {
      // The argument can supply the concrete type of a generic parameter.
      const arg = args[d.params.findIndex((p) => p.name === root)];
      if (arg)
        type = fieldPathType(
          ir,
          ir.info.get(nodeKey(arg.expr.span))?.type,
          fields,
        );
    }
    if (exceedsBound(value, limit, type))
      return `Call exceeds ${path} bound ${limit}`;
  }
  return undefined;
}
/** Throws a `range` violation when `value` is outside `range`. */
export function outOfRange(
  value: Value,
  range: { min: bigint; max: bigint; name: string },
  what: string,
  span: import("../shared/identity.js").Span,
): void {
  if (typeof value === "bigint" && (value < range.min || value > range.max))
    throw new EvaluationViolation(
      "range",
      `${what} is ${value}, outside ${range.name}'s range ${range.min}..${range.max}`,
      span,
    );
}
export class EvaluationViolation extends Error {
  constructor(
    readonly code:
      | "precondition"
      | "postcondition"
      | "arithmetic"
      | "index"
      | "range",
    message: string,
    readonly span: import("../shared/identity.js").Span,
  ) {
    super(message);
  }
}
export type Environment = Record<string, Value>;
const scalar = (v: Value): v is Scalar =>
  v === null ||
  typeof v === "string" ||
  typeof v === "boolean" ||
  typeof v === "bigint";
export function expressionValue(
  ir: ProjectIR,
  e: Expr,
  env: Environment,
  depth = 0,
): Value {
  if (depth > 128) throw Error("Pure evaluation depth exceeded");
  switch (e.kind) {
    case "literal":
      return e.value;
    case "name": {
      // The frame still has the locals of blocks that have ended.
      if (isOutcomeName(ir, e)) return { tag: e.name, value: null };
      if (Object.hasOwn(env, e.name)) return env[e.name]!;
      const t = ir.info.get(nodeKey(e.span))?.type;
      if (t?.kind === "nominal" || t?.kind === "result")
        return { tag: e.name, value: null };
      throw Error(`Unbound value ${e.name}`);
    }
    case "unknown":
      throw Error(`Unknown value: ${e.reason}`);
    case "quantifier": {
      const over = expressionValue(ir, e.binder.size, env, depth + 1),
        items =
          typeof over === "bigint"
            ? Array.from({ length: Number(over) }, (_, i) => BigInt(i))
            : over;
      if (!Array.isArray(items)) throw Error("Quantifier needs a list or Nat");
      const holds = (item: Value) =>
        expressionValue(
          ir,
          e.body,
          { ...env, [e.binder.name]: item },
          depth + 1,
        ) === true;
      return e.op === "all" ? items.every(holds) : items.some(holds);
    }
    // A list element or slice; machine expansion resolves indexed state
    // before evaluation. A position outside the list is a violation.
    case "index": {
      const base = expressionValue(ir, e.base, env, depth + 1),
        at = expressionValue(ir, e.index, env, depth + 1);
      if (!Array.isArray(base) || typeof at !== "bigint")
        throw Error("Indexing needs a list and a Nat");
      if (at < 0n || at >= BigInt(base.length))
        throw new EvaluationViolation(
          "index",
          `Index ${at} is outside a list of ${base.length}`,
          e.span,
        );
      return base[Number(at)]!;
    }
    case "slice": {
      const base = expressionValue(ir, e.base, env, depth + 1),
        bound = (x: Expr | null, otherwise: bigint) =>
          x ? expressionValue(ir, x, env, depth + 1) : otherwise;
      if (!Array.isArray(base)) throw Error("Slicing needs a list");
      const from = bound(e.from, 0n),
        to = bound(e.to, BigInt(base.length));
      if (typeof from !== "bigint" || typeof to !== "bigint")
        throw Error("Slice bounds must be Nat");
      if (from < 0n || from > to || to > BigInt(base.length))
        throw new EvaluationViolation(
          "index",
          `Slice ${from}..${to} is outside a list of ${base.length}`,
          e.span,
        );
      return base.slice(Number(from), Number(to));
    }
    case "field": {
      const base = expressionValue(ir, e.base, env, depth + 1);
      if (Array.isArray(base) && e.name === "count") return BigInt(base.length);
      if (isMap(base) && e.name === "size") return BigInt(base.map.length);
      // A String's length in Unicode code points.
      if (typeof base === "string" && e.name === "length")
        return BigInt([...base].length);
      if (isSet(base) && e.name === "size") return BigInt(base.set.length);
      if (
        base &&
        typeof base === "object" &&
        !Array.isArray(base) &&
        "fields" in base &&
        Object.hasOwn(base.fields, e.name)
      )
        return base.fields[e.name]!;
      throw Error(`Invalid field ${e.name}`);
    }
    case "list":
      return e.items.map((item) => expressionValue(ir, item, env, depth + 1));
    case "record": {
      const base = e.base ? expressionValue(ir, e.base, env, depth + 1) : null;
      if (e.base && !(base && typeof base === "object" && "fields" in base))
        throw Error("Record update needs a record value");
      return {
        record: e.name,
        fields: {
          ...(base && typeof base === "object" && "fields" in base
            ? base.fields
            : {}),
          ...Object.fromEntries(
            e.fields.map((f) => [
              f.name,
              expressionValue(ir, f.value, env, depth + 1),
            ]),
          ),
        },
      };
    }
    case "unary": {
      const v = expressionValue(ir, e.expr, env, depth + 1);
      if (!scalar(v)) throw Error("Unary operand must be scalar");
      return unary(e.op, v);
    }
    case "binary": {
      const a = expressionValue(ir, e.left, env, depth + 1);
      if (e.op === "&&" && a === false) return false;
      if (e.op === "||" && a === true) return true;
      const b = expressionValue(ir, e.right, env, depth + 1);
      if (e.op === "in") {
        if (!Array.isArray(b)) throw Error("in needs a list");
        return b.some((item) => valueKey(item) === valueKey(a));
      }
      // Two lists join: the left's elements, then the right's.
      if (e.op === "+" && Array.isArray(a) && Array.isArray(b))
        return [...a, ...b];
      if (["==", "!="].includes(e.op) && (!scalar(a) || !scalar(b)))
        return (valueKey(a) === valueKey(b)) === (e.op === "==");
      if (!scalar(a) || !scalar(b)) throw Error("Invalid binary values");
      let result: Value;
      try {
        result = binary(e.op, a, b);
      } catch (error) {
        if (!(error instanceof DivisionByZero)) throw error;
        throw new EvaluationViolation("arithmetic", error.message, e.span);
      }
      // A ranged result (`type U32 = Nat in 0..4294967295;`) fails before
      // any later step when it leaves its range.
      const type = ir.info.get(nodeKey(e.span))?.type;
      if (type?.kind === "primitive" && type.range)
        outOfRange(result, type.range, `The result of ${e.op}`, e.span);
      return result;
    }
    case "if": {
      const test = expressionValue(ir, e.test, env, depth + 1);
      if (typeof test !== "boolean") throw Error("Condition must be Bool");
      return expressionValue(ir, test ? e.yes : e.no, env, depth + 1);
    }
    case "match": {
      const subject = expressionValue(ir, e.expr, env, depth + 1);
      if (!subject || typeof subject !== "object" || !("tag" in subject))
        throw Error("Match requires a tagged value");
      const arm =
        e.arms.find((a) => a.tag === subject.tag) ??
        e.arms.find((a) => a.tag === wildcard);
      if (!arm) throw Error("Unhandled outcome " + subject.tag);
      const scope = arm.binding
        ? { ...env, [arm.binding]: subject.value }
        : env;
      return expressionValue(ir, arm.value, scope, depth + 1);
    }
    case "call": {
      const target = ir.info.get(nodeKey(e.span))?.target,
        d = target ? ir.symbols.get(target) : undefined;
      if (target?.startsWith("builtin:")) {
        const dot = e.name.indexOf("."),
          receiver = e.receiver
            ? expressionValue(ir, e.receiver, env, depth + 1)
            : dot > 0
              ? env[e.name.slice(0, dot)]
              : undefined,
          args = e.args.map((a) => expressionValue(ir, a.expr, env, depth + 1));
        let result: Value | undefined;
        try {
          result =
            mapCall(target, receiver, args) ??
            setCall(target, receiver, args) ??
            stringCall(target, receiver, args);
        } catch (error) {
          if (!(error instanceof OutOfRange)) throw error;
          throw new EvaluationViolation("index", error.message, e.span);
        }
        if (result !== undefined) return result;
      }
      if (d?.kind === "rule" && d.expr) {
        const scope: Environment = Object.create(null) as Environment;
        d.params.forEach((p, i) => {
          const arg = e.args[i];
          if (!arg) throw Error("Missing pure argument");
          scope[p.name] = expressionValue(ir, arg.expr, env, depth + 1);
        });
        const boundError = argumentBoundError(ir, d, e.args, scope);
        if (boundError)
          throw new EvaluationViolation("precondition", boundError, e.span);
        for (const pre of d.meta.requires)
          if (expressionValue(ir, pre, scope, depth + 1) !== true)
            throw new EvaluationViolation(
              "precondition",
              `Rule ${d.name} precondition failed`,
              e.span,
            );
        const result = expressionValue(ir, d.expr, scope, depth + 1);
        for (const post of d.meta.ensures)
          if (
            expressionValue(ir, post, { ...scope, result }, depth + 1) !== true
          )
            throw new EvaluationViolation(
              "postcondition",
              `Rule ${d.name} postcondition failed`,
              post.span,
            );
        return result;
      }
      if (!target)
        return {
          tag: e.name,
          value: e.args[0]
            ? expressionValue(ir, e.args[0].expr, env, depth + 1)
            : null,
        };
      throw Error(`Cannot evaluate effectful call ${e.name} as an expression`);
    }
  }
}
