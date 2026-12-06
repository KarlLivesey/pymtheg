// SPDX-License-Identifier: MIT
/** Division by zero as a checked finding: `a / b` and `a % b` need `b != 0`
 * on every path that reaches them, shown from the path facts. A divisor that
 * is 0 there, or source inputs that replay to a zero divisor, is C010 (a
 * warning when the path's reachability is not validated); one not shown to
 * be nonzero is C011. */
import type { Expr } from "../language/ast.js";
import { result } from "../reporting/report.js";
import { finding } from "../shared/identity.js";
import {
  conditionalPath,
  expressionAssumptions,
  truth,
  type Facts,
} from "./facts.js";
import type { ContractScope } from "./contracts-call.js";

export function checkDivision(
  scope: ContractScope,
  e: Expr & { kind: "binary" },
  env: Facts,
): void {
  const { ir, owner, results, blocked, confirm, invalidSource } = scope;
  const divisor = e.right;
  const nonzero: Expr = {
    kind: "binary",
    op: "!=",
    left: divisor,
    right: { kind: "literal", value: 0n, span: divisor.span },
    span: divisor.span,
  };
  const valid = truth(ir, nonzero, env);
  const witness =
    valid !== true && !invalidSource.has(owner.id)
      ? confirm(owner, env, e.span, nonzero, "arithmetic")
      : null;
  const reached = !!witness || !env.has(conditionalPath);
  const diagnostics =
    witness || valid === false
      ? [
          finding(
            "C010",
            witness
              ? `Division by zero in ${e.op} for source inputs ${JSON.stringify(witness.inputs)}. This example was replayed through the source executor.`
              : reached
                ? `Division by zero: the divisor of ${e.op} is 0 here`
                : `Division by zero if reached: the divisor of ${e.op} is 0 here. Source-path reachability has not been validated.`,
            divisor.span,
            reached ? "error" : "warning",
            [],
            [owner.name],
          ),
        ]
      : valid === null
        ? [
            finding(
              "C011",
              `The divisor of ${e.op} is not shown to be nonzero. Add a guard, or a rule such as requires divisor > 0.`,
              divisor.span,
              "warning",
              [],
              [owner.name],
            ),
          ]
        : [];
  const zero = !!witness || valid === false;
  results.push(
    result(ir, `${owner.id}/division/${e.span.start}`, "arithmetic", {
      outcome:
        zero && reached
          ? "counterexample"
          : valid === true && !blocked.has(owner.id)
            ? "established"
            : "inconclusive",
      completion: blocked.has(owner.id)
        ? "incomplete"
        : valid === true || (zero && reached)
          ? "complete"
          : "unsupported",
      diagnostics,
      ...(witness
        ? {
            method: "simulation" as const,
            witnessOrDerivation: {
              kind: "source-arithmetic-counterexamples",
              examples: [witness],
            },
            witnessValidation: "source_replayed" as const,
          }
        : zero
          ? { witnessValidation: "unvalidated" as const }
          : {}),
      assumptions: [
        ...new Set([
          ...expressionAssumptions(divisor, env),
          ...(witness?.assumptions ?? []),
        ]),
      ],
      outstandingObligations:
        zero && reached
          ? []
          : valid === null
            ? ["Establish that the divisor is nonzero"]
            : zero
              ? ["Validate source-path reachability for this division"]
              : [],
    }),
  );
}
