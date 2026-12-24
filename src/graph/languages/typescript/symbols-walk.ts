// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isLeftOut, mayLeaveOut } from "./minified.js";
import { isEntityName, unwrap } from "./symbols-syntax.js";

/**
 * What the symbols, keys and outline of a file read from its syntax tree,
 * from one walk over it. Its nodes are in source order, parents first.
 */
export interface Walked {
  /** The names whose value the file calls, or extends or implements. */
  readonly values: ReadonlySet<string>;
  /** The names it calls as a member of something. */
  readonly members: ReadonlySet<string>;
  /** The names it uses as types. */
  readonly types: ReadonlySet<string>;
  /** Every node that can be a symbol, by its kind. */
  readonly candidates: readonly ts.Node[];
  /** Its calls and `new`s, but for `import()`. */
  readonly calls: readonly (ts.CallExpression | ts.NewExpression)[];
  /** Whether functions' bodies are left out of it (minified.ts). */
  readonly leavesOut: boolean;
}
const walks = new WeakMap<ts.SourceFile, Walked>();

/** The kinds of declaration a symbol can stand for: an anchor
 * (symbols-anchor.ts), an object member or a local binding (symbols.ts). */
const CANDIDATES = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.SourceFile,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.EnumDeclaration,
  ts.SyntaxKind.InterfaceDeclaration,
  ts.SyntaxKind.TypeAliasDeclaration,
  ts.SyntaxKind.ModuleDeclaration,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.ExportAssignment,
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.EnumMember,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.ShorthandPropertyAssignment,
]);

export function walkedFile(file: ts.SourceFile): Walked {
  const known = walks.get(file);
  if (known) return known;
  const values = new Set<string>();
  const members = new Set<string>();
  const types = new Set<string>();
  const candidates: ts.Node[] = [];
  const calls: (ts.CallExpression | ts.NewExpression)[] = [];
  const asked = mayLeaveOut(file);
  let leavesOut = false;
  const value = (expression: ts.Node) => {
    const callee = unwrap(expression as ts.Expression);
    if (ts.isIdentifier(expression)) values.add(expression.text);
    else if (ts.isPropertyAccessExpression(callee))
      members.add(callee.name.text);
    else if (
      ts.isElementAccessExpression(callee) &&
      ts.isStringLiteralLike(callee.argumentExpression)
    )
      members.add(callee.argumentExpression.text);
  };
  const walk = (node: ts.Node): void => {
    if (asked && isLeftOut(node)) {
      leavesOut = true;
      return;
    }
    if (CANDIDATES.has(node.kind)) candidates.push(node);
    else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      value(node.expression);
      if (node.expression.kind !== ts.SyntaxKind.ImportKeyword)
        calls.push(node);
    } else if (ts.isTaggedTemplateExpression(node)) value(node.tag);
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
  const walked = { values, members, types, candidates, calls, leavesOut };
  walks.set(file, walked);
  return walked;
}

/** Whether a node is in a function's body that is left out. */
export function isInLeftOut(node: ts.Node): boolean {
  const file = node.getSourceFile();
  if (file.isDeclarationFile || !walkedFile(file).leavesOut) return false;
  for (let at = node; at.parent; at = at.parent) if (isLeftOut(at)) return true;
  return false;
}

/** Nodes whose children the visit leaves alone: module imports, exports and
 * export assignments of a name, whose names it reads as the node's links.
 * None of what is under one is a symbol or a call. */
export function skipsChildren(node: ts.Node): boolean {
  return (
    (ts.isImportDeclaration(node) &&
      ts.isStringLiteralLike(node.moduleSpecifier)) ||
    ts.isExportDeclaration(node) ||
    (ts.isExportAssignment(node) && isEntityName(unwrap(node.expression))) ||
    ts.isImportEqualsDeclaration(node)
  );
}
