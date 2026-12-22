// SPDX-License-Identifier: MIT
import ts from "typescript";
import { statistics } from "./analysis-common.js";
import { flowLimit } from "./flow-limit.js";
import { isFunctionLike, unwrap } from "./symbols-syntax.js";

/** The checker joins immediately invoked functions to the outer flow. */
function repeatedInvocations(source: ts.SourceFile): boolean {
  let seen = false;
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement)) continue;
    const call = unwrap(statement.expression);
    if (!ts.isCallExpression(call) || !isFunctionLike(call.expression))
      continue;
    if (seen) return true;
    seen = true;
  }
  return false;
}

export type SourceOrderCheck = (
  checker: ts.TypeChecker,
  source: ts.SourceFile,
) => boolean;

/**
 * A JavaScript bundle of immediately invoked functions is one long flow to
 * the checker, which walks it again for each question extraction asks out of
 * order. Checking such a file first, top to bottom, fills the checker's flow
 * caches in one pass.
 *
 * On a throw or TS2563, the checker may have disabled flow analysis for
 * every later question. Return false to discard it and disable optional
 * checks across this project's sessions, limiting it to one renewal.
 */
export function sourceOrderCheck(): SourceOrderCheck {
  let enabled = flowLimit.watched;
  return (checker, source) => {
    if (
      !enabled ||
      !(source.flags & ts.NodeFlags.JavaScriptFile) ||
      !repeatedInvocations(source)
    )
      return true;
    const reports = flowLimit.reports;
    try {
      (
        checker as ts.TypeChecker & {
          getDiagnostics(file: ts.SourceFile): readonly ts.Diagnostic[];
        }
      ).getDiagnostics(source);
      if (flowLimit.reports === reports) return true;
    } catch {
      // A failed optional check leaves the same need for a fresh checker.
    }
    enabled = false;
    statistics.renewals++;
    return false;
  };
}
