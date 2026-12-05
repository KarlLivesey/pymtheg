// SPDX-License-Identifier: MIT
import ts from "typescript";
import { boundedPhase } from "./checker-bound.js";
import { fromVirtual } from "./project.js";
import { createTaintRetry, taintReadSite } from "./taint-retry.js";
import { computeTaint } from "./taint-walk.js";
import {
  BUDGET_REACHED,
  EMPTY,
  memo,
  skipFor,
  taintStatistics,
  unknownTaints,
  walkProgress,
  type Taint,
  type TaintInput,
} from "./taint-state.js";

export {
  aliasChain,
  causesOfSymbol,
  DEPENDENCIES,
  usesOwnerTypeParameters,
} from "./taint-dependencies.js";
export {
  CAUSE_CAP,
  markTaintExhausted,
  taintExhausted,
  taintStatistics,
  taintUnknown,
  UNKNOWN_CAUSE,
  type Taint,
  type TaintInput,
} from "./taint-state.js";

/**
 * The most steps one program's taint walk may take: a node visited while
 * looking for seeds or reading a declaration's parts, an edge followed to
 * the fixpoint, and a cause stored, compared or copied. A count, never a time or memory reading, so the outcome
 * depends only on the snapshot. Far above every measured pin
 * (docs/changes/C-13.md). A walk that reaches it stops: its program's taint
 * is unknown, and the module reports every link that would have consulted
 * it as unresolved (`taint-budget-exhausted`), never as untainted.
 */
export const TAINT_BUDGET = 8_000_000;
/** Budgets other than TAINT_BUDGET, per checker (a test passes one in). */
// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
const budgetFor = new WeakMap<ts.TypeChecker, number>();
/** Sets this checker's walk budget (tests use a small one; see index.ts). */
export function setTaintBudget(checker: ts.TypeChecker, steps: number): void {
  budgetFor.set(checker, steps);
}

export function taintOf(input: TaintInput, failed: boolean): Taint {
  if (!failed) return EMPTY;
  const known = memo.get(input.checker);
  if (known) return known;
  let steps = 0;
  const budget = skipFor.has(input.checker)
    ? 0
    : (budgetFor.get(input.checker) ?? TAINT_BUDGET);
  let allowed = budget;
  const step = () => {
    walkProgress.phaseSteps[walkProgress.phase] =
      (walkProgress.phaseSteps[walkProgress.phase] ?? 0) + 1;
    if (++steps > allowed) throw BUDGET_REACHED;
  };
  /**
   * C-52: the walk is linear in the program's dependence graph (every edge
   * is followed once per growth of its source), so the budget grows with
   * it: the base, plus EDGE_STEPS per edge. A walk whose cost is linear in
   * its graph finishes; only superlinear growth of cause sets meets it.
   */
  const grow = (edges: number) => {
    if (allowed) allowed = budget + EDGE_STEPS * edges;
  };
  if (budget) taintStatistics.walks++;
  walkProgress.phase = "seeds";
  walkProgress.phaseSteps = {};
  walkProgress.causeSteps = 0;
  walkProgress.lastStop = undefined;
  let result: Taint | undefined;
  try {
    // Each checker call has an instantiation bound; past it the call stops
    // as a stack limit does (checker-bound.ts).
    const retry = createTaintRetry(input.checker);
    return (result = boundedPhase(
      input.checker,
      () => computeTaint(input, step, grow, retry),
      () => taintReadSite(retry),
    ));
  } finally {
    taintStatistics.maxSteps = Math.max(taintStatistics.maxSteps, steps);
    if (budget) {
      // program-reader: taint-observation (scoped-readers.ts PROGRAM_READERS)
      const files = input.program
        .getSourceFiles()
        .map((source) => fromVirtual(source.fileName))
        .filter(
          (path): path is string =>
            path !== undefined && input.captured.has(path),
        );
      let largest = 0;
      for (const set of result?.all.values() ?? [])
        largest = Math.max(largest, set.size);
      taintStatistics.log.push({
        sources: files.length,
        failed: files.filter((path) => input.invalid(path)).length,
        declarations: walkProgress.lastDeclarations,
        edges: walkProgress.lastEdges,
        steps: { ...walkProgress.phaseSteps },
        causeSteps: walkProgress.causeSteps,
        tainted: result && !unknownTaints.has(result) ? result.all.size : -1,
        weak: result ? result.weak.size : -1,
        largestCauses: largest,
        exhausted: !result || unknownTaints.has(result),
        ...(walkProgress.lastStop ? { stoppedBy: walkProgress.lastStop } : {}),
        heapUsed: process.memoryUsage().heapUsed,
      });
    }
  }
}

/** Budget steps allowed per dependence edge, above the base (C-52). */
export const EDGE_STEPS = 4;
