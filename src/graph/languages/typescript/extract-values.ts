// SPDX-License-Identifier: MIT
import ts from "typescript";
import { anchorOf, kindOf } from "./symbols.js";
import {
  type Extraction,
  type ExtractionState,
  insideWith,
  LIMIT,
  syntax,
} from "./extract-context.js";

/** Graph symbol kinds whose declaration a value use names. */
const VALUE_KINDS = new Set([
  "function",
  "class",
  "constant",
  "variable",
  "enum",
]);

/**
 * Value references: a checkout function, class, enum or variable named as a
 * value (a callback argument, a property value, an assignment's right side, a
 * returned or compared value) gets one `references` link per owner to the
 * declaration the checker resolves the name to. Calls, `new`, tags, JSX tags,
 * heritage clauses and export clauses have their own links; the object of a
 * member access is the member link's receiver; a write is not a use.
 */
export function valueReferences(state: ExtractionState) {
  const ex = state as Extraction;
  const { checker, lexicalReferences } = state;

  function namesValue(node: ts.Identifier): boolean {
    const parent = node.parent;
    if (syntax.getAssignmentTargetKind(node) || insideWith(node)) return false;
    if (ts.isShorthandPropertyAssignment(parent)) return parent.name === node;
    if (!syntax.isInExpressionContext(node)) return false;
    if (
      ((ts.isCallExpression(parent) ||
        ts.isNewExpression(parent) ||
        ts.isPropertyAccessExpression(parent) ||
        ts.isElementAccessExpression(parent) ||
        ts.isExpressionWithTypeArguments(parent)) &&
        parent.expression === node) ||
      (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
      (ts.isTaggedTemplateExpression(parent) && parent.tag === node) ||
      ((ts.isJsxOpeningElement(parent) ||
        ts.isJsxSelfClosingElement(parent) ||
        ts.isJsxClosingElement(parent)) &&
        parent.tagName === node)
    )
      return false;
    return true;
  }

  function valueReference(owner: string, node: ts.Identifier): void {
    if (!namesValue(node)) return;
    const parent = node.parent;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : ex.symbolOf(node);
    if (!symbol || symbol === LIMIT) return;
    const value =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const declaration = value.valueDeclaration;
    const anchor = declaration && anchorOf(declaration);
    if (
      !anchor ||
      !ex.inCheckout(declaration) ||
      !VALUE_KINDS.has(kindOf(anchor))
    )
      return;
    let seen = lexicalReferences.get(owner);
    if (!seen) lexicalReferences.set(owner, (seen = new Set()));
    if (seen.has(anchor)) return;
    seen.add(anchor);
    ex.link(
      owner,
      "references",
      node.text,
      node,
      ex.targetsOf(symbol, "value"),
    );
  }
  return { valueReference };
}
