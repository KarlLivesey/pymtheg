// SPDX-License-Identifier: MIT
/** Operations defined only for some operands, as checked findings shown
 * from the path facts:
 * - `a / b` and `a % b` need `b != 0`: a divisor that is 0, or source inputs
 *   that replay to one, is C010; one not shown to be nonzero is C011.
 * - `xs[i]` needs `i < xs.count`, `xs[a..b]` needs `a <= b && b <= xs.count`
 *   and a String's `s.slice(a, b)` needs `a <= b && b <= s.length`: a position
 *   outside the list or String, or source inputs that replay to one, is C013;
 *   one not shown in range is C014.
 * A definite finding is a warning when the path's reachability is not
 * validated. */
import { nodeKey, type Expr } from "../language/ast.js";
import type { ProjectIR } from "../semantic/core.js";
import type { Type } from "../semantic/core-types.js";
import { stringBuiltin } from "../semantic/core-strings.js";
import { callReceiver } from "./facts-core.js";
import { result } from "../reporting/report.js";
import { finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import {
  conditionalPath,
  expressionAssumptions,
  truth,
  type Facts,
} from "./facts.js";
import type { ContractScope } from "./contracts-call.js";

/** What one operation needs, and how its findings read. */
interface Requirement {
  mode: "arithmetic" | "index";
  /** The property id segment: `division` or `index`. */
  property: string;
  /** Holds exactly when the operation is defined. */
  condition: Expr;
  /** Where the findings point. */
  at: Span;
  /** Its assumptions are the result's. */
  subject: Expr;
  codes: { violated: string; unshown: string };
  /** The executor's violation code a replayed witness must give, when it
   * differs from `mode` (a range result: `range`, not division's). */
  replay?: "range";
  /** The definite finding: replayed `inputs`, reached, or if reached. */
  violated: (inputs: string | null, reached: boolean) => string;
  unshown: string;
  obligation: string;
  /** What a definite finding on an unvalidated path still needs. */
  reach: string;
}

const literal = (value: bigint, span: Span): Expr => ({
  kind: "literal",
  value,
  span,
});
const compare = (op: string, left: Expr, right: Expr): Expr => ({
  kind: "binary",
  op,
  left,
  right,
  span: right.span,
});

/** The requirement of a division, list index or slice, or String slice; null
 * for any other expression and for a slice with no bounds. */
export function requirement(ir: ProjectIR, e: Expr): Requirement | null {
  if (e.kind === "binary" && (e.op === "/" || e.op === "%"))
    return {
      mode: "arithmetic",
      property: "division",
      condition: compare("!=", e.right, literal(0n, e.right.span)),
      at: e.right.span,
      subject: e.right,
      codes: { violated: "C010", unshown: "C011" },
      violated: (inputs, reached) =>
        inputs
          ? `Division by zero in ${e.op} for source inputs ${inputs}. This example was replayed through the source executor.`
          : reached
            ? `Division by zero: the divisor of ${e.op} is 0 here`
            : `Division by zero if reached: the divisor of ${e.op} is 0 here. Source-path reachability has not been validated.`,
      unshown: `The divisor of ${e.op} is not shown to be nonzero. Add a guard, or a rule such as requires divisor > 0.`,
      obligation: "Establish that the divisor is nonzero",
      reach: "Validate source-path reachability for this division",
    };
  if (e.kind === "index" || e.kind === "slice")
    return positions(
      e,
      "list",
      { kind: "field", base: e.base, name: "count", span: e.base.span },
      e.kind === "index" ? { at: e.index } : { from: e.from, to: e.to },
    );
  // `s.slice(from, to)` on a String, by code point.
  const text = e.kind === "call" ? callReceiver(e) : undefined;
  if (
    e.kind === "call" &&
    text &&
    ir.info.get(nodeKey(e.span))?.target === stringBuiltin.slice &&
    e.args.length === 2
  )
    return positions(
      e,
      "String",
      { kind: "field", base: text, name: "length", span: e.span },
      { from: e.args[0]!.expr, to: e.args[1]!.expr },
    );
  return null;
}
/** A ranged type's values, as the type checker resolved them. */
type Range = { min: bigint; max: bigint; name: string };
const rangeOf = (t: Type | undefined): Range | undefined =>
  t?.kind === "primitive" ? t.range : undefined;
/** The range of an expression's value, or of a written type. */
const valueRange = (ir: ProjectIR, e: Expr) =>
  rangeOf(ir.info.get(nodeKey(e.span))?.type);
const typeRange = (ir: ProjectIR, type: Span) =>
  rangeOf(ir.types.get(nodeKey(type)));
/** `value` within `range`: a ranged result of `+ - * / %`, or a value a
 * typed let converts to a ranged type (C016 when it is not, C017 when it is
 * not shown to be). */
function withinRange(
  value: Expr,
  range: Range,
  what: string,
  hint: string,
): Requirement {
  const span = value.span,
    bounds = `${range.name}'s range ${range.min}..${range.max}`;
  return {
    mode: "arithmetic",
    property: "range",
    condition: {
      kind: "binary",
      op: "&&",
      left: compare(">=", value, literal(range.min, span)),
      right: compare("<=", value, literal(range.max, span)),
      span,
    },
    at: span,
    subject: value,
    codes: { violated: "C016", unshown: "C017" },
    replay: "range",
    violated: (inputs, reached) =>
      inputs
        ? `${what} leaves ${bounds} for source inputs ${inputs}. This example was replayed through the source executor.`
        : reached
          ? `${what} leaves ${bounds} here`
          : `${what} leaves ${bounds} here if reached. Source-path reachability has not been validated.`,
    unshown: `${what} is not shown to stay within ${bounds}. ${hint}`,
    obligation: `Establish that ${what.toLowerCase()} stays within ${bounds}`,
    reach: `Validate source-path reachability for this ${range.name} value`,
  };
}
/** A guard on both factors that the interval facts prove keeps their
 * product in `range`: each within the square root of its smaller bound. */
function productGuard(range: Range): string {
  const limit =
      range.min < 0n && -range.min < range.max ? -range.min : range.max,
    k = squareRoot(limit);
  return range.min < 0n
    ? `if -${k} <= a && a <= ${k} && -${k} <= b && b <= ${k}`
    : `if a <= ${k} && b <= ${k}`;
}
/** The largest whole number whose square is at most `n` (n >= 0). */
function squareRoot(n: bigint): bigint {
  if (n < 2n) return n;
  let x = n,
    y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}
/** The range a ranged result of `+ - * / %` must stay in, or null. */
export function rangedArithmetic(ir: ProjectIR, e: Expr): Requirement | null {
  if (e.kind !== "binary" || !["+", "-", "*", "/", "%"].includes(e.op))
    return null;
  const range = valueRange(ir, e);
  return range
    ? withinRange(
        e,
        range,
        `The result of ${e.op}`,
        e.op === "-"
          ? "Add a guard, for example if b <= a."
          : e.op === "*"
            ? `Add a guard, for example ${productGuard(range)}.`
            : e.op === "+"
              ? `Add a guard, for example if a <= ${range.max} - b.`
              : "Add a guard on its operands.",
      )
    : null;
}
/** A typed let's conversion of `value` to the ranged type at `type`, or
 * null when the value is already of that range or a narrower one. */
export function narrowing(
  ir: ProjectIR,
  value: Expr,
  type: Span,
): Requirement | null {
  const range = typeRange(ir, type),
    from = valueRange(ir, value);
  if (!range || (from && from.min >= range.min && from.max <= range.max))
    return null;
  return withinRange(
    value,
    range,
    `The value converted to ${range.name}`,
    `Add a guard, for example if n <= ${range.max}.`,
  );
}
/** A position `at`, or slice bounds, within a list or String of `size`. */
function positions(
  e: Expr,
  what: "list" | "String",
  size: Expr,
  bounds: { at: Expr } | { from: Expr | null; to: Expr | null },
): Requirement | null {
  const conditions =
    "at" in bounds
      ? [compare("<", bounds.at, size)]
      : [
          ...(bounds.from && bounds.to
            ? [compare("<=", bounds.from, bounds.to)]
            : []),
          ...((bounds.to ?? bounds.from)
            ? [compare("<=", (bounds.to ?? bounds.from)!, size)]
            : []),
        ];
  if (!conditions.length) return null;
  const condition = conditions.reduce((a, b) => ({
    kind: "binary",
    op: "&&",
    left: a,
    right: b,
    span: e.span,
  }));
  const bound = "at" in bounds ? "The index is" : "The slice bounds are",
    outside = `${bound} outside the ${what}`;
  return {
    mode: "index",
    property: "index",
    condition,
    at: e.span,
    subject: condition,
    codes: { violated: "C013", unshown: "C014" },
    violated: (inputs, reached) =>
      inputs
        ? `${outside} for source inputs ${inputs}. This example was replayed through the source executor.`
        : reached
          ? `${outside} here`
          : `${outside} here if reached. Source-path reachability has not been validated.`,
    unshown: `${bound} not shown to be within the ${what}. Add a guard, or a rule such as ${what === "list" ? "requires i < xs.count" : "requires to <= s.length"}.`,
    obligation: `Establish that ${bound.toLowerCase()} within the ${what}`,
    reach: `Validate source-path reachability for this ${what} position`,
  };
}

export function checkDefined(
  scope: ContractScope,
  need: Requirement,
  span: Span,
  env: Facts,
  /** The property's own position, when not `span`'s start. */
  id: number = span.start,
): void {
  const { ir, owner, results, blocked, confirm, invalidSource } = scope;
  const valid = truth(ir, need.condition, env);
  const witness =
    valid !== true && !invalidSource.has(owner.id)
      ? confirm(owner, env, span, need.condition, need.replay ?? need.mode)
      : null;
  const reached = !!witness || !env.has(conditionalPath);
  const diagnostics =
    witness || valid === false
      ? [
          finding(
            need.codes.violated,
            need.violated(
              witness ? JSON.stringify(witness.inputs) : null,
              reached,
            ),
            need.at,
            reached ? "error" : "warning",
            [],
            [owner.name],
          ),
        ]
      : valid === null
        ? [
            finding(
              need.codes.unshown,
              need.unshown,
              need.at,
              "warning",
              [],
              [owner.name],
            ),
          ]
        : [];
  const undefinedHere = !!witness || valid === false;
  results.push(
    result(ir, `${owner.id}/${need.property}/${id}`, need.mode, {
      outcome:
        undefinedHere && reached
          ? "counterexample"
          : valid === true && !blocked.has(owner.id)
            ? "established"
            : "inconclusive",
      completion: blocked.has(owner.id)
        ? "incomplete"
        : valid === true || (undefinedHere && reached)
          ? "complete"
          : "unsupported",
      diagnostics,
      ...(witness
        ? {
            method: "simulation" as const,
            witnessOrDerivation: {
              kind: `source-${need.mode}-counterexamples`,
              examples: [witness],
            },
            witnessValidation: "source_replayed" as const,
          }
        : undefinedHere
          ? { witnessValidation: "unvalidated" as const }
          : {}),
      assumptions: [
        ...new Set([
          ...expressionAssumptions(need.subject, env),
          ...(witness?.assumptions ?? []),
        ]),
      ],
      outstandingObligations:
        undefinedHere && reached
          ? []
          : valid === null
            ? [need.obligation]
            : undefinedHere
              ? [need.reach]
              : [],
    }),
  );
}
