// SPDX-License-Identifier: MIT
import { openCondition, type GuardPlace } from "./open-conditions.js";
import type { Open } from "../shared/open.js";
import { callable, type ProjectIR } from "../semantic/core.js";
import {
  nodeKey,
  exprChildren,
  type Expr,
  type Arg,
  type Callable,
} from "../language/ast.js";
import {
  fact,
  truth,
  refineResolved,
  feasible,
  unknown,
  typeFact,
  pathFact,
  conditionalPath,
  expressionAssumptions,
  argumentFacts,
  type Fact,
  type Facts,
} from "./facts.js";
import { forgetPaths } from "./facts-core.js";
import { result, location, type AnalysisResult } from "../reporting/report.js";
import { finding } from "../shared/finding.js";
import type { Span } from "../shared/identity.js";
import type { contractWitnessSearch } from "./contract-witness.js";
import { contractCandidate } from "./contract-candidate.js";

type Diagnostic = ReturnType<typeof finding>;

/** One callable's contract analysis: its inputs and the findings it collects. */
export interface ContractScope {
  ir: ProjectIR;
  owner: Callable;
  guaranteesPossible: (callee: Callable) => boolean;
  confirm: ReturnType<typeof contractWitnessSearch>;
  results: AnalysisResult[];
  blocked: Set<string>;
  invalidSource: Set<string>;
  postFailures: Diagnostic[];
  conditionalReturns: Diagnostic[];
  postPending: string[];
  postAssumptions: Set<string>;
  /** Returns (and fall-through exits) checked against the postconditions. */
  exits: number;
  /** Where a guard for the next call would stand, if that is not at the call. */
  guardPlace?: GuardPlace | undefined;
  /** That only what stands is asked, and nobody reads why something falls. */
  isAskedAgain: boolean;
  /** How much was done: at each step all that is known is gone through. */
  steps: number;
}
export const countStep = (
  scope: ContractScope,
  env: Facts,
  times = 1,
): void => {
  // A step has work of its own too, as much as for so many facts.
  scope.steps += times * (30 + env.size);
};

export function hasCall(e: Expr): boolean {
  return e.kind === "call" || exprChildren(e).some(hasCall);
}

/** Check one call's preconditions and return what it may assume of the result. */
export function checkCall(
  scope: ContractScope,
  span: Span,
  args: Arg[],
  env: Facts,
): Fact {
  const { ir, owner, confirm, results, blocked, invalidSource } = scope;
  const target = ir.info.get(nodeKey(span))?.target,
    callee = target ? ir.symbols.get(target) : undefined;
  if (!callee || !callable(callee)) return unknown;
  const answer = typeFact(callee.result);
  if (!callee.meta.requires.length && !callee.meta.ensures.length)
    return answer;
  const values: Facts = argumentFacts(
      callee.params,
      args.map((a) => a.expr),
      env,
      (arg) => fact(ir, arg, env),
    ),
    pending: string[] = [],
    open: Open[] = [],
    diagnostics: ReturnType<typeof finding>[] = [],
    reviews: ReturnType<typeof finding>[] = [],
    candidates: {
      arguments: Record<string, string | boolean>;
      precondition: Span;
    }[] = [],
    confirmed: NonNullable<ReturnType<typeof confirm>>[] = [],
    assumptions = [
      ...new Set([
        ...(env.get(pathFact)?.assumptions ?? []),
        ...args.flatMap((arg) => expressionAssumptions(arg.expr, env)),
      ]),
    ];
  const leave = (text: string, pre: Expr, isBroken: boolean) => {
    pending.push(text);
    if (!scope.isAskedAgain)
      open.push(
        openCondition(
          ir,
          owner,
          callee,
          pre,
          args,
          env,
          span,
          isBroken,
          scope.guardPlace,
        ),
      );
  };
  for (const [preIndex, pre] of callee.meta.requires.entries()) {
    const valid = truth(ir, pre, values);
    const witness =
      valid !== true &&
      !invalidSource.has(owner.id) &&
      !invalidSource.has(callee.id)
        ? confirm(owner, env, span, pre)
        : null;
    if (witness) {
      confirmed.push(witness);
      assumptions.push(...witness.assumptions);
      diagnostics.push(
        finding(
          "C004",
          `Call to ${callee.name} violates its precondition for source inputs ${JSON.stringify(witness.inputs)}. This example was replayed through the source executor.`,
          span,
          "error",
          [pre.span],
          [owner.name, callee.name],
        ),
      );
      continue;
    }
    if (
      valid === false &&
      (env.has(conditionalPath) || args.some((arg) => hasCall(arg.expr)))
    ) {
      leave(
        "Validate source-path reachability before claiming a precondition counterexample.",
        pre,
        true,
      );
      reviews.push(
        finding(
          "C009",
          `Call to ${callee.name} violates its precondition if reached. Source-path reachability has not been validated; this is not a confirmed counterexample.`,
          span,
          "warning",
          [pre.span],
          [owner.name, callee.name],
        ),
      );
    } else if (valid === false)
      diagnostics.push(
        finding(
          "C004",
          `Call to ${callee.name} violates its precondition`,
          span,
          "error",
          [pre.span],
          [owner.name, callee.name],
        ),
      );
    else if (valid === null) {
      leave(
        `Establish ${callee.name} precondition at ${location(ir.snapshot, span)}`,
        pre,
        false,
      );
      const candidate = contractCandidate(ir, pre, values);
      if (candidate) {
        candidates.push({ arguments: candidate, precondition: pre.span });
        const inputs = callee.params
          .flatMap((p, i) => {
            if (!Object.hasOwn(candidate, p.name)) return [];
            const arg = args[i]?.expr;
            const source =
              arg?.kind === "name" && arg.name !== p.name
                ? ` (${arg.name})`
                : "";
            return [`${p.name}${source} = ${String(candidate[p.name])}`];
          })
          .join(", ");
        reviews.push(
          finding(
            "C006",
            `Review a possible precondition failure in ${callee.name}: ${inputs}. These candidate arguments fit individually inferred ranges and fail the rule; joint reachability is unvalidated.`,
            span,
            "warning",
            [pre.span],
            [owner.name, callee.name],
          ),
        );
      } else
        reviews.push(
          finding(
            "C007",
            `Caller rule ${preIndex + 1} of ${callee.name} is not established by the supported analysis. Review the arguments and rule or add a guard; no concrete candidate was inferred.`,
            span,
            "warning",
            [pre.span],
            [owner.name, callee.name],
          ),
        );
    }
  }
  const usable =
    !pending.length &&
    !diagnostics.length &&
    !blocked.has(callee.id) &&
    scope.guaranteesPossible(callee);
  let returned = answer;
  if (usable && callee.kind === "op" && callee.meta.ensures.length) {
    // The return value shadows a parameter named result, including its fields
    // and any relations tied to the argument's binding.
    if (values.has("result")) {
      forgetPaths(values, "result");
      values.set("result", { ...answer, bindingId: nodeKey(span) });
    } else values.set("result", answer);
    let consistent = true;
    for (const condition of callee.meta.ensures)
      consistent = refineResult(ir, condition, values) && consistent;
    returned = values.get("result") ?? answer;
    if (consistent && feasible(values)) {
      assumptions.push(`Trusted abstract postconditions of ${callee.id}`);
      returned = {
        ...returned,
        assumptions: [
          ...new Set([
            ...assumptions,
            `Trusted abstract postconditions of ${callee.id}`,
          ]),
        ],
      };
    } else {
      returned = unknown;
      diagnostics.push(
        finding(
          "V002",
          `Call to ${callee.name} has contradictory assumed guarantees ${callee.params.length ? "for these inputs" : "for this call"}`,
          span,
          "error",
          callee.meta.ensures.map((e) => e.span),
        ),
      );
    }
  }
  results.push(
    result(ir, owner.id + "/call-contract/" + span.start, "call-contract", {
      outcome: diagnostics.length
        ? "counterexample"
        : pending.length || blocked.has(owner.id)
          ? "inconclusive"
          : "established",
      completion: blocked.has(owner.id)
        ? "incomplete"
        : pending.length
          ? "unsupported"
          : "complete",
      ...(confirmed.length ? { method: "simulation" as const } : {}),
      diagnostics: [...diagnostics, ...reviews],
      ...(confirmed.length
        ? {
            witnessOrDerivation: {
              kind: "source-call-counterexamples",
              examples: confirmed,
            },
            witnessValidation: "source_replayed" as const,
          }
        : candidates.length
          ? {
              witnessOrDerivation: {
                kind: "candidate-call-arguments",
                candidates,
                limitation:
                  "Arguments fit independent inferred ranges. Joint source-path reachability has not been validated; this is not a confirmed counterexample.",
              },
              witnessValidation: "unvalidated" as const,
            }
          : reviews.some((review) => review.code === "C009")
            ? { witnessValidation: "unvalidated" as const }
            : {}),
      outstandingObligations: [...new Set(pending)],
      open,
      assumptions,
    }),
  );
  if (pending.length || diagnostics.length || blocked.has(callee.id))
    env.set(conditionalPath, unknown);
  return usable ? returned : unknown;
}

/** Narrow only the abstract result, never caller arguments. Unsupported clauses
 * retain their uncertainty; supported conjuncts still follow from the assumption. */
function refineResult(ir: ProjectIR, condition: Expr, values: Facts): boolean {
  if (condition.kind === "binary" && condition.op === "&&") {
    const left = refineResult(ir, condition.left, values);
    const right = refineResult(ir, condition.right, values);
    return left && right;
  }
  if (truth(ir, condition, values) === false) return false;
  if (
    (condition.kind === "name" && condition.name === "result") ||
    (condition.kind === "unary" &&
      condition.op === "!" &&
      condition.expr.kind === "name" &&
      condition.expr.name === "result")
  ) {
    refineResolved(ir, values, condition, true);
    return feasible(values);
  }
  if (condition.kind !== "binary") return true;
  let left = condition.left,
    right = condition.right,
    op = condition.op;
  if (right.kind === "name" && right.name === "result") {
    [left, right] = [right, left];
    op =
      (
        { "<": ">", ">": "<", "<=": ">=", ">=": "<=" } as Record<string, string>
      )[op] ?? op;
  }
  if (left.kind !== "name" || left.name !== "result") return true;
  const constant = fact(ir, right, values);
  if (
    constant.kind === "integer" &&
    constant.min !== null &&
    constant.min === constant.max
  )
    refineResolved(
      ir,
      values,
      {
        ...condition,
        op,
        left,
        right: { kind: "literal", value: constant.min, span: right.span },
      },
      true,
    );
  if (
    constant.kind === "boolean" &&
    constant.value !== null &&
    (op === "==" || op === "!=")
  )
    refineResolved(
      ir,
      values,
      left,
      op === "==" ? constant.value : !constant.value,
    );
  return feasible(values);
}
