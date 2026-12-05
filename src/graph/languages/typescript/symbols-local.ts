// SPDX-License-Identifier: MIT
import ts from "typescript";
import { anchorOf } from "./symbols-anchor.js";
import { isStatementContainer, rootDeclaration } from "./symbols-syntax.js";

/**
 * Local bindings: a parameter, a local variable or destructured name, or a
 * local interface or type alias. Each is a leaf graph symbol only when its
 * file calls a value of that name (a call, `new`, tag, JSX tag or `extends`)
 * or names a type of that name, so plain locals never become symbols. The
 * test is syntax only, so every program gives a file the same keys. A local
 * binding never owns or contains another symbol.
 */
interface UsedNames {
  values: ReadonlySet<string>;
  types: ReadonlySet<string>;
}
const usedNames = new WeakMap<ts.SourceFile, UsedNames>();

function namesOf(file: ts.SourceFile): UsedNames {
  const known = usedNames.get(file);
  if (known) return known;
  const values = new Set<string>();
  const types = new Set<string>();
  const value = (expression: ts.Node) => {
    if (ts.isIdentifier(expression)) values.add(expression.text);
  };
  const walk = (node: ts.Node): void => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node))
      value(node.expression);
    else if (ts.isTaggedTemplateExpression(node)) value(node.tag);
    else if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))
      value(node.tagName);
    else if (ts.isExpressionWithTypeArguments(node)) {
      value(node.expression);
      if (ts.isIdentifier(node.expression)) types.add(node.expression.text);
    } else if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName))
      types.add(node.typeName.text);
    ts.forEachChild(node, walk);
  };
  walk(file);
  const names = { values, types };
  usedNames.set(file, names);
  return names;
}

/** What a local binding is: its symbol kind, or undefined when it is not one. */
export function localBindingKind(node: ts.Node): string | undefined {
  if (
    (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) &&
    !isStatementContainer(node.parent)
  )
    return namesOf(node.getSourceFile()).types.has(node.name.text)
      ? ts.isInterfaceDeclaration(node)
        ? "interface"
        : "type"
      : undefined;
  if (
    !(
      ts.isParameter(node) ||
      ts.isVariableDeclaration(node) ||
      ts.isBindingElement(node)
    ) ||
    // A JSDoc function type's parameters can have no name.
    !node.name ||
    !ts.isIdentifier(node.name) ||
    !namesOf(node.getSourceFile()).values.has(node.name.text) ||
    anchorOf(node)
  )
    return undefined;
  if (ts.isParameter(node))
    return hasBody(node.parent) ? "parameter" : undefined;
  const root = ts.isBindingElement(node) ? rootOf(node) : node;
  if (!root) return undefined;
  if (ts.isParameter(root))
    return hasBody(root.parent) ? "parameter" : undefined;
  const list = root.parent;
  // A module-level variable is an anchor or an alias of an import.
  if (
    !ts.isVariableDeclarationList(list) ||
    (ts.isVariableStatement(list.parent) &&
      isStatementContainer(list.parent.parent))
  )
    return undefined;
  return list.flags & (ts.NodeFlags.Const | ts.NodeFlags.Using)
    ? "constant"
    : "variable";
}

/** The variable or parameter a destructured name belongs to. */
function rootOf(
  node: ts.BindingElement,
): ts.VariableDeclaration | ts.ParameterDeclaration | undefined {
  const variable = rootDeclaration(node);
  if (variable) return variable;
  let current: ts.Node = node;
  while (
    ts.isBindingElement(current) ||
    ts.isObjectBindingPattern(current) ||
    ts.isArrayBindingPattern(current)
  )
    current = current.parent;
  return ts.isParameter(current) ? current : undefined;
}

/** A parameter of a function with a body, which a call can reach. */
const hasBody = (signature: ts.Node) =>
  (ts.isFunctionDeclaration(signature) ||
    ts.isFunctionExpression(signature) ||
    ts.isArrowFunction(signature) ||
    ts.isMethodDeclaration(signature) ||
    ts.isConstructorDeclaration(signature) ||
    ts.isGetAccessorDeclaration(signature) ||
    ts.isSetAccessorDeclaration(signature)) &&
  !!signature.body;
