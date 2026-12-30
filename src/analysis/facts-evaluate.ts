// SPDX-License-Identifier: MIT
import type { Expr } from "../language/ast.js";
import { nodeKey } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import {
  unknown,
  expressionAssumptions,
  joinFacts,
  argumentFacts,
  bindFact,
  pathKey,
  type Fact,
  type Facts,
} from "./facts-core.js";
import { difference, integerConstant } from "./facts-affine.js";
export function fact(ir: ProjectIR, e: Expr, env: Facts, depth = 0): Fact {
  const value = evaluateFact(ir, e, env, depth);
  const assumptions = [
    ...new Set([
      ...expressionAssumptions(e, env),
      ...(value.assumptions ?? []),
    ]),
  ];
  return assumptions.length ? { ...value, assumptions } : value;
}
function evaluateFact(ir: ProjectIR, e: Expr, env: Facts, depth = 0): Fact {
  if (depth > 64) return unknown;
  switch (e.kind) {
    case "literal":
      return typeof e.value === "bigint"
        ? { kind: "integer", min: e.value, max: e.value }
        : typeof e.value === "boolean"
          ? { kind: "boolean", value: e.value }
          : unknown;
    case "name":
    case "field": {
      const key = pathKey(e);
      return (key !== undefined && env.get(key)) || unknown;
    }
    case "unary": {
      const a = fact(ir, e.expr, env, depth + 1);
      if (e.op === "!" && a.kind === "boolean")
        return { kind: "boolean", value: a.value === null ? null : !a.value };
      if (e.op === "-" && a.kind === "integer")
        return {
          kind: "integer",
          min: a.max === null ? null : -a.max,
          max: a.min === null ? null : -a.min,
        };
      return unknown;
    }
    case "binary": {
      if (["==", "!="].includes(e.op)) {
        const name =
          e.left.kind === "name"
            ? e.left
            : e.right.kind === "name"
              ? e.right
              : null;
        const literal =
          name === e.left ? integerConstant(e.right) : integerConstant(e.left);
        const range = name ? env.get(name.name) : null;
        if (
          range?.kind === "integer" &&
          literal !== null &&
          range.excluded?.includes(literal)
        )
          return { kind: "boolean", value: e.op === "!=" };
      }
      if ([">", ">=", "<", "<=", "==", "!="].includes(e.op)) {
        const range = difference(e.left, e.right, env);
        if (range) {
          const { min, max } = range;
          let value: boolean | null = null;
          switch (e.op) {
            case ">":
              value =
                min !== null && min > 0n
                  ? true
                  : max !== null && max <= 0n
                    ? false
                    : null;
              break;
            case ">=":
              value =
                min !== null && min >= 0n
                  ? true
                  : max !== null && max < 0n
                    ? false
                    : null;
              break;
            case "<":
              value =
                max !== null && max < 0n
                  ? true
                  : min !== null && min >= 0n
                    ? false
                    : null;
              break;
            case "<=":
              value =
                max !== null && max <= 0n
                  ? true
                  : min !== null && min > 0n
                    ? false
                    : null;
              break;
            case "==":
              value =
                min === 0n && max === 0n
                  ? true
                  : (min !== null && min > 0n) || (max !== null && max < 0n)
                    ? false
                    : null;
              break;
            case "!=":
              value =
                min === 0n && max === 0n
                  ? false
                  : (min !== null && min > 0n) || (max !== null && max < 0n)
                    ? true
                    : null;
              break;
          }
          if (value !== null) return { kind: "boolean", value };
        }
      }
      const a = fact(ir, e.left, env, depth + 1),
        b = fact(ir, e.right, env, depth + 1);
      if (["&&", "||"].includes(e.op)) {
        const av = a.kind === "boolean" ? a.value : null,
          bv = b.kind === "boolean" ? b.value : null;
        return {
          kind: "boolean",
          value:
            e.op === "&&"
              ? av === false || bv === false
                ? false
                : av === true && bv === true
                  ? true
                  : null
              : av === true || bv === true
                ? true
                : av === false && bv === false
                  ? false
                  : null,
        };
      }
      if (a.kind === "integer" && b.kind === "integer") {
        const amin = a.min,
          amax = a.max,
          bmin = b.min,
          bmax = b.max;
        let value: boolean | null;
        switch (e.op) {
          case ">":
            value =
              amin !== null && bmax !== null && amin > bmax
                ? true
                : amax !== null && bmin !== null && amax <= bmin
                  ? false
                  : null;
            break;
          case ">=":
            value =
              amin !== null && bmax !== null && amin >= bmax
                ? true
                : amax !== null && bmin !== null && amax < bmin
                  ? false
                  : null;
            break;
          case "<":
            return fact(
              ir,
              { ...e, op: ">", left: e.right, right: e.left },
              env,
              depth + 1,
            );
          case "<=":
            return fact(
              ir,
              { ...e, op: ">=", left: e.right, right: e.left },
              env,
              depth + 1,
            );
          case "==":
          case "!=": {
            const same =
                amin !== null &&
                amin === amax &&
                amin === bmin &&
                bmin === bmax,
              apart =
                (amax !== null && bmin !== null && amax < bmin) ||
                (bmax !== null && amin !== null && bmax < amin);
            value = same ? e.op === "==" : apart ? e.op === "!=" : null;
            break;
          }
          case "+":
            return {
              kind: "integer",
              min: amin !== null && bmin !== null ? amin + bmin : null,
              max: amax !== null && bmax !== null ? amax + bmax : null,
            };
          case "-":
            return {
              kind: "integer",
              min: amin !== null && bmax !== null ? amin - bmax : null,
              max: amax !== null && bmin !== null ? amax - bmin : null,
            };
          case "*":
            if (
              amin !== null &&
              amax !== null &&
              bmin !== null &&
              bmax !== null
            ) {
              const ns = [amin * bmin, amin * bmax, amax * bmin, amax * bmax];
              return {
                kind: "integer",
                min: ns.reduce((a, b) => (a < b ? a : b)),
                max: ns.reduce((a, b) => (a > b ? a : b)),
              };
            }
            return unknown;
          // Known for a positive divisor. Division truncates toward zero
          // (as the executor's), so the quotient grows with the dividend
          // and moves toward zero as the divisor grows: its bounds are at
          // the corners, with zero for an unbounded divisor.
          case "/":
            if (amin !== null && amin >= 0n && bmin !== null && bmin > 0n)
              return {
                kind: "integer",
                min: bmax !== null ? amin / bmax : 0n,
                max: amax !== null ? amax / bmin : null,
              };
            if (amin !== null && amax !== null && bmin !== null && bmin > 0n) {
              const qs = [amin / bmin, amax / bmin];
              if (bmax !== null) qs.push(amin / bmax, amax / bmax);
              else qs.push(0n);
              return {
                kind: "integer",
                min: qs.reduce((a, b) => (a < b ? a : b)),
                max: qs.reduce((a, b) => (a > b ? a : b)),
              };
            }
            return unknown;
          case "%":
            if (amin !== null && amin >= 0n && bmin !== null && bmin > 0n) {
              const below = bmax !== null ? bmax - 1n : null;
              return {
                kind: "integer",
                min: 0n,
                max:
                  amax !== null && (below === null || amax < below)
                    ? amax
                    : below,
              };
            }
            return unknown;
          default:
            return unknown;
        }
        return { kind: "boolean", value };
      }
      if (
        a.kind === "boolean" &&
        b.kind === "boolean" &&
        ["==", "!="].includes(e.op)
      )
        return {
          kind: "boolean",
          value:
            a.value === null || b.value === null
              ? null
              : e.op === "=="
                ? a.value === b.value
                : a.value !== b.value,
        };
      return unknown;
    }
    case "call": {
      const target = ir.info.get(nodeKey(e.span))?.target,
        d = target ? ir.symbols.get(target) : undefined;
      if (d?.kind !== "rule" || !d.expr) return unknown;
      const args = argumentFacts(
        d.params,
        e.args.map((a) => a.expr),
        env,
        (arg) => fact(ir, arg, env, depth + 1),
      );
      // A rule's body is usable only under its own established caller conditions.
      // Otherwise evaluating it could justify a later call on an invalid path.
      for (const condition of d.meta.requires) {
        const value = fact(ir, condition, args, depth + 1);
        if (value.kind !== "boolean" || value.value !== true) return unknown;
      }
      // Given more than its bound, for certain, a run refuses the call.
      for (const [name, most] of Object.entries(d.meta.bounds))
        for (const key of [name, `${name}.count`, `${name}.size`]) {
          const known = args.get(key);
          if (known?.kind === "integer" && (known.min ?? most) > most)
            return unknown;
        }
      return fact(ir, d.expr, args, depth + 1);
    }
    case "if": {
      const test = fact(ir, e.test, env, depth + 1);
      if (test.kind === "boolean" && test.value !== null)
        return fact(ir, test.value ? e.yes : e.no, env, depth + 1);
      return joinValues([
        fact(ir, e.yes, env, depth + 1),
        fact(ir, e.no, env, depth + 1),
      ]);
    }
    case "match":
      // Arm bindings are unknown values; the result covers every arm.
      return joinValues(
        e.arms.map((arm) => {
          const local = new Map(env);
          if (arm.binding) bindFact(local, arm.binding, arm.span);
          return fact(ir, arm.value, local, depth + 1);
        }),
      );
    default:
      return unknown;
  }
}
/** One value covering every branch, by the same join used for paths. */
function joinValues(values: Fact[]): Fact {
  return joinFacts(values.map((v) => new Map([["", v]]))).get("") ?? unknown;
}
export function truth(ir: ProjectIR, e: Expr, env: Facts): boolean | null {
  const f = fact(ir, e, env);
  return f.kind === "boolean" ? f.value : null;
}
