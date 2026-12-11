// SPDX-License-Identifier: MIT
import ts from "typescript";
import { statistics } from "./analysis-common.js";
import { flowLimit } from "./checker-bound.js";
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
  phase: "warm" | "extract",
) => boolean;

/**
 * Let the checker cache JavaScript flow types in source order before
 * extraction asks out of order. With repeated top-level IIFEs, even
 * warming declarations can retrace the whole preceding flow, so check
 * those roots before their first warm-up query.
 *
 * On a throw or TS2563, the checker may have disabled flow analysis for
 * every later question. Return false to discard it and disable optional
 * checks across this project's sessions, limiting it to one renewal.
 */
export function sourceOrderCheck(): SourceOrderCheck {
  let enabled = flowLimit.watched;
  const early = new WeakMap<ts.TypeChecker, WeakSet<ts.SourceFile>>();
  return (checker, source, phase) => {
    if (
      !enabled ||
      !(source.flags & ts.NodeFlags.JavaScriptFile) ||
      early.get(checker)?.has(source) ||
      (phase === "warm" && !repeatedInvocations(source))
    )
      return true;
    const reports = flowLimit.reports;
    try {
      (
        checker as ts.TypeChecker & {
          getDiagnostics(file: ts.SourceFile): readonly ts.Diagnostic[];
        }
      ).getDiagnostics(source);
      if (flowLimit.reports === reports) {
        if (phase === "warm") {
          let checked = early.get(checker);
          if (!checked) early.set(checker, (checked = new WeakSet()));
          checked.add(source);
        }
        return true;
      }
    } catch {
      // A failed optional check leaves the same need for a fresh checker.
    }
    enabled = false;
    statistics.renewals++;
    return false;
  };
}
