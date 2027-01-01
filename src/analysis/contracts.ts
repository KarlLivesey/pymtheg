// SPDX-License-Identifier: MIT
import { openCauses } from "../reporting/open-causes.js";
import { orNoted, type Open } from "../shared/open.js";
import type { Callable } from "../language/ast.js";
import {
  askedAgain,
  neededPromises,
  type AskedAgain,
} from "./needed-promises.js";
import { callable, blockedSymbols, type ProjectIR } from "../semantic/core.js";
import { nodeKey } from "../language/ast.js";
import { initialFacts, unknown, conditionalPath } from "./facts.js";
import { result, type AnalysisResult } from "../reporting/report.js";
import { finding } from "../shared/finding.js";
import { contractWitnessSearch } from "./contract-witness.js";
import { guaranteeCheck } from "./feasibility.js";
import type { ContractScope } from "./contracts-call.js";
import { checkExpression, checkReturn, walk } from "./contracts-walk.js";
export function analyseContracts(
  ir: ProjectIR,
  guaranteesPossible = guaranteeCheck(ir),
  budget = askedAgain(),
): AnalysisResult[] {
  const results: AnalysisResult[] = [],
    blocked = blockedSymbols(ir),
    invalidSource = blockedSymbols(ir, false),
    causes = openCauses(ir),
    confirm = contractWitnessSearch(ir, invalidSource);
  for (const owner of ir.declarations)
    if (callable(owner)) {
      const shared = { ir, owner, guaranteesPossible, blocked, invalidSource },
        own: AnalysisResult[] = [],
        scope = { ...shared, ...startOf(own), confirm };
      analyseCallable(scope);
      nameNeeded(shared, own, scope.steps, budget, causes);
      results.push(...own);
    }
  return results;
}
const startOf = (results: AnalysisResult[]) => ({
  results,
  postFailures: [],
  conditionalReturns: [],
  postPending: [],
  postAssumptions: new Set<string>(),
  exits: 0,
  steps: 0,
  isAskedAgain: false,
});
/** The properties that hold, however often each was asked. */
function standing(all: readonly AnalysisResult[]): Set<string> {
  const ids = new Set(all.map(({ propertyId }) => propertyId));
  for (const { propertyId, outcome } of all)
    if (outcome !== "established") ids.delete(propertyId);
  return ids;
}

/** Names for each result that holds what it rests on. */
function nameNeeded(
  shared: Pick<
    ContractScope,
    "ir" | "owner" | "guaranteesPossible" | "blocked" | "invalidSource"
  >,
  own: AnalysisResult[],
  /** What it took to ask once. */
  steps: number,
  budget: AskedAgain,
  causes: (id: string) => Open[],
): void {
  const { ir, owner } = shared,
    holds = [...standing(own)];
  const needed = holds.length
    ? neededPromises(ir, owner, holds, steps, budget, (trial, asked) => {
        const again: AnalysisResult[] = [];
        analyseCallable({
          ...shared,
          ...startOf(again),
          ir: trial,
          owner: asked,
          // A contract with less in it is possible where the whole one is.
          guaranteesPossible: ({ id }) =>
            shared.guaranteesPossible(ir.symbols.get(id) as Callable),
          // Nobody reads why it falls.
          confirm: () => null,
          isAskedAgain: true,
        });
        const now = standing(again),
          asks = new Set(again.map(({ propertyId }) => propertyId));
        // A call of which nothing is asked has no result without its promise.
        for (const id of holds) if (!asks.has(id)) now.add(id);
        return now;
      })
    : undefined;
  for (const one of own) {
    const { takes, isAll } = needed?.get(one.propertyId) ?? { takes: [] };
    // Several for one property have been put together since.
    if (shared.blocked.has(owner.id))
      one.open = orNoted(causes(owner.id), one.outstandingObligations);
    one.takes = takes;
    if (isAll) one.takesAll = true;
  }
}
/** Check one callable's calls, assertions and postconditions. */
function analyseCallable(scope: ContractScope): void {
  const { ir, owner, confirm, results, blocked, invalidSource } = scope,
    { postFailures, conditionalReturns, postPending, postAssumptions } = scope;
  const env = initialFacts(owner, ir);
  if (owner.meta.requires.length) env.set(conditionalPath, unknown);
  if (owner.body) {
    const fallthrough = walk(scope, owner.body, env);
    if (fallthrough) checkReturn(scope, fallthrough, null);
  }
  if (owner.cancel) {
    const cleanup = new Map(env);
    cleanup.set(conditionalPath, unknown);
    walk(scope, owner.cancel, cleanup, true);
  }
  if (owner.expr) {
    checkExpression(scope, owner.expr, env);
    checkReturn(scope, env, owner.expr);
  }
  const confirmedReturns: NonNullable<ReturnType<typeof confirm>>[] = [];
  if (
    owner.kind === "flow" &&
    !invalidSource.has(owner.id) &&
    postPending.length
  ) {
    for (const condition of owner.meta.ensures) {
      if (
        postFailures.some((f) =>
          f.related.some((s) => nodeKey(s) === nodeKey(condition.span)),
        )
      )
        continue;
      const example = confirm(
        owner,
        initialFacts(owner, ir),
        condition.span,
        condition,
        "postcondition",
      );
      if (!example) continue;
      confirmedReturns.push(example);
      postFailures.push(
        finding(
          "C005",
          `Return guarantee fails for source inputs ${JSON.stringify(example.inputs)}. This example was replayed through the source executor.`,
          condition.span,
          "error",
        ),
      );
      for (const assumption of example.assumptions)
        postAssumptions.add(assumption);
    }
  }
  if (owner.kind !== "op" && owner.meta.ensures.length)
    results.push(
      result(ir, owner.id + "/postconditions", "contracts", {
        outcome: postFailures.length
          ? "counterexample"
          : postPending.length || !scope.exits || blocked.has(owner.id)
            ? "inconclusive"
            : "established",
        completion: blocked.has(owner.id)
          ? "incomplete"
          : confirmedReturns.length
            ? "complete"
            : postPending.length || !scope.exits
              ? "unsupported"
              : "complete",
        diagnostics: [
          ...postFailures,
          ...conditionalReturns.filter(
            (f) =>
              !confirmedReturns.some((e) =>
                f.related.some((s) => nodeKey(s) === nodeKey(e.condition)),
              ),
          ),
        ],
        ...(confirmedReturns.length
          ? {
              method: "simulation" as const,
              witnessValidation: "source_replayed" as const,
            }
          : conditionalReturns.length
            ? { witnessValidation: "unvalidated" as const }
            : {}),
        assumptions: [...postAssumptions],
        outstandingObligations: confirmedReturns.length
          ? []
          : postPending.length
            ? [...new Set(postPending)]
            : !scope.exits
              ? ["No feasible return was established"]
              : [],
        witnessOrDerivation: confirmedReturns.length
          ? {
              kind: "source-return-counterexamples",
              examples: confirmedReturns,
            }
          : {
              method: "branch-sensitive scalar intervals",
              checkedReturns: scope.exits,
            },
      }),
    );
}
