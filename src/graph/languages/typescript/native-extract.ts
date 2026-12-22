// SPDX-License-Identifier: MIT
// What extraction withholds while the native compiler answers only names
// (native-checker.ts): a link that rests on a type is kept, unresolved, never
// taken from a name that can stand for something else.
import ts from "typescript";
import type { Extraction, Targets } from "./extract-context.js";
import { TypeQuestion } from "./native-checker.js";

const WITHHELD = "receiver-unverified";

/** Changes `ex`'s parts, which read one another through it, before a visit. */
export function withholdTypes(ex: Extraction): void {
  const { calleeTarget, targetsOf } = ex;
  const guarded = (ask: () => Targets): Targets => {
    try {
      return ask();
    } catch (error) {
      if (!(error instanceof TypeQuestion)) throw error;
      return { targets: [], reason: WITHHELD };
    }
  };
  ex.targetsOf = (query, meaning) => guarded(() => targetsOf(query, meaning));
  ex.calleeTarget = (callee, expression) => {
    if (ts.isPropertyAccessExpression(expression)) {
      const { expression: receiver, name } = expression;
      return {
        at: name,
        symbol: { reason: WITHHELD, receiver, name: name.text },
      };
    }
    if (ts.isElementAccessExpression(expression))
      return {
        at: expression,
        symbol: { reason: WITHHELD, receiver: expression.expression },
      };
    const found = calleeTarget(callee, expression);
    // A name taken out of a value: the member it stands for has a type.
    const declaration = found.symbol.symbol?.declarations?.[0];
    return declaration &&
      ts.isBindingElement(declaration) &&
      ts.isObjectBindingPattern(declaration.parent)
      ? { at: found.at, symbol: { reason: WITHHELD } }
      : found;
  };
  ex.destructuredMember = () => undefined;
  ex.memberImplements = () => {};
  // Which declarations of one global agree is a question about types.
  ex.unitsConflict = () => true;
}
