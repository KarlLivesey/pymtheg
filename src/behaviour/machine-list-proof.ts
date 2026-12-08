// SPDX-License-Identifier: MIT
// Whether a List state's bound obligation (`w within max N (event)`,
// `w not empty (event)`) holds at every length, whatever the search reaches.
// The length `w.count` stays in 0..N by construction (machine-lists.ts): it
// starts at most N, an append is reached only at a length below N, a removal
// only above 0, and nothing else writes it. So an obligation that is true at
// each length 0..N, with every slot, other state and event binder unknown,
// holds in every reachable state. Unknowns follow three-valued logic:
// `false && x` is false and `true || x` is true; any other operation on an
// unknown is unknown, and so is an operation that fails.
import type { Expr, Machine } from "../language/ast.js";
import { binary, unary, type Scalar } from "../shared/operators.js";

/** A value, or undefined where it is not known. */
type Known = Scalar | undefined;

function value(e: Expr, count: string, at: bigint): Known {
  switch (e.kind) {
    case "literal":
      return e.value;
    case "name":
      return e.name === count ? at : undefined;
    case "unary": {
      const v = value(e.expr, count, at);
      return v === undefined ? undefined : attempt(() => unary(e.op, v));
    }
    case "binary": {
      const a = value(e.left, count, at),
        b = value(e.right, count, at);
      if (e.op === "&&") {
        if (a === false || b === false) return false;
        return a === true && b === true ? true : undefined;
      }
      if (e.op === "||") {
        if (a === true || b === true) return true;
        return a === false && b === false ? false : undefined;
      }
      return a === undefined || b === undefined
        ? undefined
        : attempt(() => binary(e.op, a, b));
    }
    default:
      return undefined;
  }
}

const attempt = (f: () => Scalar): Known => {
  try {
    return f();
  } catch {
    return undefined;
  }
};

/** Whether `obligation` is true at every length 0..`most` of the list whose
 * length state is `count`, whatever else holds. */
export function holdsAtEveryLength(
  obligation: Expr,
  count: string,
  most: bigint,
): boolean {
  for (let at = 0n; at <= most; at++)
    if (value(obligation, count, at) !== true) return false;
  return true;
}

/** How a checked machine's invariant is shown to hold in every reachable
 * state before any search, or undefined. Judged on the invariant as the
 * search checks it, after every lowering that rewrites it (division
 * protection, binder expansion, data and time lowering). */
export function lengthProof(
  invariant: Machine["invariants"][number],
): string | undefined {
  const bound = invariant.lengthBound;
  return bound && holdsAtEveryLength(invariant.expr, bound.count, bound.most)
    ? `the event's guard rules it out at every length 0..${bound.most} of ${bound.count}, whatever the elements`
    : undefined;
}
