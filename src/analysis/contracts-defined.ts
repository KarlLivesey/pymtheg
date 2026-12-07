// SPDX-License-Identifier: MIT
/** Operations defined only for some operands, as checked findings shown
 * from the path facts:
 * - `a / b` and `a % b` need `b != 0`: a divisor that is 0, or source inputs
 *   that replay to one, is C010; one not shown to be nonzero is C011.
 * - `xs[i]` needs `i < xs.count`, and `xs[a..b]` needs
 *   `a <= b && b <= xs.count`: a position outside the list, or source inputs
 *   that replay to one, is C013; one not shown in range is C014.
 * A definite finding is a warning when the path's reachability is not
 * validated. */
import type { Expr } from "../language/ast.js";
import { result } from "../reporting/report.js";
import { finding, type Span } from "../shared/identity.js";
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

/** The requirement of a division, list index or slice; null for any other
 * expression and for a slice with no bounds. */
export function requirement(e: Expr): Requirement | null {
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
  if (e.kind !== "index" && e.kind !== "slice") return null;
  const count: Expr = {
    kind: "field",
    base: e.base,
    name: "count",
    span: e.base.span,
  };
  const conditions =
    e.kind === "index"
      ? [compare("<", e.index, count)]
      : [
          ...(e.from && e.to ? [compare("<=", e.from, e.to)] : []),
          ...((e.to ?? e.from)
            ? [compare("<=", (e.to ?? e.from)!, count)]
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
  const what = e.kind === "index" ? "The index is" : "The slice bounds are";
  return {
    mode: "index",
    property: "index",
    condition,
    at: e.span,
    subject: condition,
    codes: { violated: "C013", unshown: "C014" },
    violated: (inputs, reached) =>
      inputs
        ? `${what} outside the list for source inputs ${inputs}. This example was replayed through the source executor.`
        : reached
          ? `${what} outside the list here`
          : `${what} outside the list here if reached. Source-path reachability has not been validated.`,
    unshown: `${what} not shown to be within the list. Add a guard, or a rule such as requires i < xs.count.`,
    obligation: `Establish that ${what.toLowerCase()} within the list`,
    reach: "Validate source-path reachability for this list position",
  };
}

export function checkDefined(
  scope: ContractScope,
  need: Requirement,
  span: Span,
  env: Facts,
): void {
  const { ir, owner, results, blocked, confirm, invalidSource } = scope;
  const valid = truth(ir, need.condition, env);
  const witness =
    valid !== true && !invalidSource.has(owner.id)
      ? confirm(owner, env, span, need.condition, need.mode)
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
    result(ir, `${owner.id}/${need.property}/${span.start}`, need.mode, {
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
