// SPDX-License-Identifier: MIT
import { writeKind } from "./written-to.js";
import ts from "typescript";
import {
  anchorOf,
  isScopedDeclaration,
  kindOf,
  localBindingKind,
} from "./symbols.js";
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

/** Local binding symbols that hold values. */
const LOCAL_VALUE_KINDS = new Set(["parameter", "constant", "variable"]);

/**
 * Value references: a checkout function, class, enum or variable named as a
 * value (a callback argument, a property value, an assignment's right side, a
 * returned or compared value) gets one `references` link per owner to the
 * declaration the checker resolves the name to. Calls, `new`, tags, JSX tags,
 * heritage clauses and export clauses have their own links; the object of a
 * member access is the member link's receiver; a write is not a use. A
 * scoped local declaration keeps the references it had before: every
 * expression use of its name.
 */
export function valueReferences(state: ExtractionState) {
  const ex = state as Extraction;
  const { checker, file, lexicalReferences, scopedNames } = state;

  /** Any expression use that is not a callee or a member name. */
  function namesAny(node: ts.Identifier): boolean {
    const parent = node.parent;
    if (ts.isShorthandPropertyAssignment(parent))
      return parent.name === node && !insideWith(node);
    return (
      syntax.isInExpressionContext(node) &&
      !(
        (ts.isFunctionExpression(parent) || ts.isClassExpression(parent)) &&
        parent.name === node
      ) &&
      !(ts.isPropertyAccessExpression(parent) && parent.name === node) &&
      !(
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) &&
        parent.expression === node
      ) &&
      !(ts.isTaggedTemplateExpression(parent) && parent.tag === node) &&
      !insideWith(node)
    );
  }
  /** A use as a value with no link of its own: not a write, receiver, JSX tag or heritage. */
  function namesValue(node: ts.Identifier): boolean {
    const parent = node.parent;
    return (
      !writeKind(node) &&
      !(
        (ts.isPropertyAccessExpression(parent) ||
          ts.isElementAccessExpression(parent) ||
          ts.isExpressionWithTypeArguments(parent)) &&
        parent.expression === node
      ) &&
      !(
        (ts.isJsxOpeningElement(parent) ||
          ts.isJsxSelfClosingElement(parent) ||
          ts.isJsxClosingElement(parent)) &&
        parent.tagName === node
      )
    );
  }

  function valueReference(owner: string, node: ts.Identifier): void {
    if (!namesAny(node)) return;
    const value = namesValue(node);
    // A scoped declaration (a local function, class or enum) keeps every
    // expression use; other declarations only value uses.
    if (!value && !scopedNames.has(node.text)) return;
    const parent = node.parent;
    const symbol = ts.isShorthandPropertyAssignment(parent)
      ? checker.getShorthandAssignmentValueSymbol(parent)
      : ex.symbolOf(node);
    if (!symbol || symbol === LIMIT) return;
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    const declaration = target.valueDeclaration;
    if (!declaration) return;
    // A local binding with a symbol (one its file calls) named as a value.
    const local =
      value &&
      declaration.getSourceFile() === file &&
      LOCAL_VALUE_KINDS.has(localBindingKind(declaration) ?? "");
    const anchor = local ? declaration : anchorOf(declaration);
    if (!anchor || !ex.inCheckout(declaration)) return;
    const scoped =
      anchor.getSourceFile() === file && isScopedDeclaration(anchor);
    if (!local && !scoped && !(value && VALUE_KINDS.has(kindOf(anchor))))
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
