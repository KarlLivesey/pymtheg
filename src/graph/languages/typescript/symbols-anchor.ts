// SPDX-License-Identifier: MIT
import ts from "typescript";
import type { SourceRange } from "../../types.js";
import {
  commonJsAssignment,
  commonJsTarget,
  directlyInvoked,
  eligibleVariable,
  isEntityName,
  isFunctionLike,
  isOverloadable,
  isStatementContainer,
  localFunctionInitializer,
  outerExpression,
  overloadGroup,
  returnedFunction,
  rootDeclaration,
  unwrap,
} from "./symbols-syntax.js";

/** Which declaration node stands for each graph symbol, and its kind, name, container and range. */
/** The anchored declaration that holds an expression (variable, default export, CommonJS export). */
function holderOf(expression: ts.Node): ts.Node | undefined {
  const current = outerExpression(expression);
  const parent = current.parent;
  if (
    (ts.isVariableDeclaration(parent) && parent.initializer === current) ||
    (ts.isExportAssignment(parent) && parent.expression === current) ||
    (ts.isBinaryExpression(parent) && parent.right === current)
  )
    return anchorOf(parent) === parent ? parent : undefined;
  return undefined;
}

/**
 * Each node's anchor (null: none). The answer reads only the node and its
 * syntax tree, which never change after parsing, so it is computed once per
 * node: extraction asks for the same declarations' anchors at every
 * reference, and each answer scans the declaration's siblings.
 */
const anchors = new WeakMap<ts.Node, ts.Node | null>();

/**
 * The kinds `computeAnchor` decides; every other node has no anchor. Most of
 * a file's nodes are other kinds, asked about once each: they skip the memo.
 */
const anchorKinds = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.SourceFile,
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.PropertyAccessExpression,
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
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.EnumMember,
  ts.SyntaxKind.MethodSignature,
  ts.SyntaxKind.PropertySignature,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.PropertyAssignment,
]);

/** Canonical symbol node for a declaration, or undefined when it is not a graph symbol. */
export function anchorOf(node: ts.Node): ts.Node | undefined {
  if (!anchorKinds.has(node.kind)) return undefined;
  const known = anchors.get(node);
  if (known !== undefined) return known ?? undefined;
  const anchor = computeAnchor(node);
  anchors.set(node, anchor ?? null);
  return anchor;
}

function computeAnchor(node: ts.Node): ts.Node | undefined {
  if (ts.isSourceFile(node)) return node;
  if (ts.isParameter(node)) {
    // Constructor parameter properties are class properties. Compiler
    // parameters in JSDoc function types can have no name.
    const owner = node.parent.parent;
    if (
      !node.name ||
      !ts.isIdentifier(node.name) ||
      !owner ||
      !ts.isParameterPropertyDeclaration(node, node.parent)
    )
      return undefined;
    return (
      ts.isClassDeclaration(owner)
        ? isStatementContainer(owner.parent) && anchorOf(owner) === owner
        : ts.isClassExpression(owner) && !!holderOf(owner)
    )
      ? node
      : undefined;
  }
  const parent = node.parent;
  if (!parent) return undefined;
  if (
    ts.isPropertyAccessExpression(node) &&
    ts.isBinaryExpression(parent) &&
    parent.left === node
  )
    return anchorOf(parent);
  if (ts.isFunctionDeclaration(node))
    return isStatementContainer(parent) || node.name
      ? overloadGroup(node).head
      : undefined;
  if (ts.isClassDeclaration(node) || ts.isEnumDeclaration(node))
    return isStatementContainer(parent) || node.name ? node : undefined;
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node))
    return isStatementContainer(parent) ? node : undefined;
  if (ts.isModuleDeclaration(node))
    return isStatementContainer(parent) || ts.isModuleDeclaration(parent)
      ? node
      : undefined;
  if (ts.isVariableDeclaration(node))
    return ts.isIdentifier(node.name) &&
      (eligibleVariable(node) || localFunctionInitializer(node))
      ? node
      : undefined;
  if (ts.isBindingElement(node)) {
    const root = rootDeclaration(node);
    return ts.isIdentifier(node.name) && root && eligibleVariable(root)
      ? node
      : undefined;
  }
  if (ts.isExportAssignment(node))
    return isStatementContainer(parent) &&
      !isEntityName(unwrap(node.expression))
      ? node
      : undefined;
  if (ts.isBinaryExpression(node))
    return commonJsAssignment(node) ? node : undefined;
  if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    if (directlyInvoked(node)) return node;
    const enclosing = outerExpression(node).parent;
    const factory =
      ts.isReturnStatement(enclosing) && ts.isBlock(enclosing.parent)
        ? enclosing.parent.parent
        : enclosing;
    if (ts.isArrowFunction(factory) || ts.isFunctionExpression(factory)) {
      const binding = holderOf(factory);
      if (
        binding &&
        ts.isVariableDeclaration(binding) &&
        returnedFunction(binding) === node
      )
        return node;
    }
    return holderOf(node);
  }
  if (ts.isClassExpression(node) || ts.isObjectLiteralExpression(node))
    return holderOf(node);
  if (ts.isEnumMember(node))
    return isStatementContainer(parent.parent) && anchorOf(parent) === parent
      ? node
      : undefined;
  if (
    ts.isMethodSignature(node) ||
    ts.isPropertySignature(node) ||
    ((ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
      ts.isInterfaceDeclaration(parent))
  )
    return ts.isInterfaceDeclaration(parent) && anchorOf(parent) === parent
      ? ts.isMethodSignature(node)
        ? overloadGroup(node).head
        : node
      : undefined;
  if (
    ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isPropertyAssignment(node)
  ) {
    if (ts.isObjectLiteralExpression(parent)) {
      // Only callable members of a module-level object literal are symbols.
      if (
        ts.isConstructorDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        (ts.isPropertyAssignment(node) && !isFunctionLike(node.initializer))
      )
        return undefined;
      return holderOf(parent) ? node : undefined;
    }
    if (!ts.isClassLike(parent) || ts.isPropertyAssignment(node))
      return undefined;
    const owner = ts.isClassDeclaration(parent)
      ? isStatementContainer(parent.parent) && anchorOf(parent) === parent
      : !!holderOf(parent);
    if (!owner) return undefined;
    return ts.isMethodDeclaration(node) || ts.isConstructorDeclaration(node)
      ? overloadGroup(node).head
      : node;
  }
  return undefined;
}

export function kindOf(anchor: ts.Node): string {
  if (ts.isSourceFile(anchor)) return "module";
  if (
    ts.isFunctionDeclaration(anchor) ||
    ts.isFunctionExpression(anchor) ||
    ts.isArrowFunction(anchor)
  )
    return "function";
  if (ts.isClassDeclaration(anchor)) return "class";
  if (ts.isInterfaceDeclaration(anchor)) return "interface";
  if (ts.isTypeAliasDeclaration(anchor)) return "type";
  if (ts.isEnumDeclaration(anchor)) return "enum";
  if (ts.isEnumMember(anchor)) return "enum-member";
  if (ts.isModuleDeclaration(anchor)) return "namespace";
  if (ts.isConstructorDeclaration(anchor)) return "constructor";
  if (ts.isGetAccessorDeclaration(anchor)) return "getter";
  if (ts.isSetAccessorDeclaration(anchor)) return "setter";
  if (ts.isMethodDeclaration(anchor) || ts.isMethodSignature(anchor))
    return "method";
  if (ts.isPropertyAssignment(anchor))
    return isFunctionLike(anchor.initializer) ? "method" : "property";
  if (
    ts.isPropertyDeclaration(anchor) ||
    ts.isPropertySignature(anchor) ||
    ts.isParameter(anchor)
  )
    return "property";
  const value = ts.isVariableDeclaration(anchor)
    ? anchor.initializer
    : ts.isExportAssignment(anchor)
      ? anchor.expression
      : ts.isBinaryExpression(anchor)
        ? anchor.right
        : undefined;
  if (value && isFunctionLike(value)) return "function";
  if (value && ts.isClassExpression(unwrap(value))) return "class";
  if (ts.isVariableDeclaration(anchor) || ts.isBindingElement(anchor)) {
    const root = ts.isVariableDeclaration(anchor)
      ? anchor
      : rootDeclaration(anchor)!;
    return (root.parent as ts.VariableDeclarationList).flags &
      (ts.NodeFlags.Const | ts.NodeFlags.Using)
      ? "constant"
      : "variable";
  }
  return "constant";
}

export function memberName(name: ts.PropertyName): string {
  if (
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isNumericLiteral(name)
  )
    return name.text;
  if (ts.isStringLiteralLike(name)) return JSON.stringify(name.text);
  return name.getText().replace(/\s+/g, " ");
}
export function nameOf(anchor: ts.Node): string {
  if (ts.isSourceFile(anchor)) return anchor.fileName.slice(1);
  if (ts.isConstructorDeclaration(anchor)) return "constructor";
  if (ts.isExportAssignment(anchor))
    return anchor.isExportEquals ? "export=" : "default";
  if (ts.isBinaryExpression(anchor)) return commonJsTarget(anchor.left)!;
  if (ts.isModuleDeclaration(anchor))
    return anchor.flags & ts.NodeFlags.GlobalAugmentation
      ? "global"
      : ts.isStringLiteral(anchor.name)
        ? JSON.stringify(anchor.name.text)
        : anchor.name.text;
  const name = (anchor as ts.NamedDeclaration).name;
  if (!name && (ts.isArrowFunction(anchor) || ts.isFunctionExpression(anchor)))
    return "(anonymous function)";
  if (!name) return "default";
  if (ts.isIdentifier(name)) return name.text;
  return memberName(name as ts.PropertyName);
}

/** The anchored container that qualifies this symbol's identity, or the source file. */
export function containerOf(anchor: ts.Node): ts.Node | undefined {
  if (ts.isSourceFile(anchor)) return undefined;
  if (ts.isParameter(anchor)) {
    const owner = anchor.parent.parent;
    return ts.isClassExpression(owner) ? holderOf(owner) : owner;
  }
  let statement: ts.Node = anchor;
  const variable = ts.isBindingElement(anchor)
    ? rootDeclaration(anchor)
    : ts.isVariableDeclaration(anchor)
      ? anchor
      : undefined;
  if (variable && ts.isVariableDeclarationList(variable.parent))
    statement = variable.parent.parent;
  else if (ts.isBinaryExpression(anchor)) statement = anchor.parent;
  const parent = statement.parent;
  if (ts.isSourceFile(parent)) return parent;
  // A namespace is a container only if it is a symbol itself: one inside a
  // plain block (`{ namespace N { interface I {} } }`, invalid code the
  // binder still accepts) is not, so its members belong further out.
  if (ts.isModuleBlock(parent) && anchorOf(parent.parent) === parent.parent)
    return parent.parent;
  if (ts.isModuleDeclaration(parent) && anchorOf(parent) === parent)
    return parent;
  for (
    let current: ts.Node | undefined = parent;
    current;
    current = current.parent
  ) {
    const container = anchorOf(current);
    if (container) return container;
  }
  return anchor.getSourceFile();
}

/** The existing graph owner of a declaration without its own symbol. */
export function enclosingAnchor(node: ts.Node): ts.Node {
  for (let parent = node.parent; parent; parent = parent.parent) {
    const anchor = anchorOf(parent);
    if (anchor) return anchor;
  }
  return node.getSourceFile();
}

export function rangeOf(anchor: ts.Node): SourceRange {
  const file = anchor.getSourceFile();
  if (ts.isSourceFile(anchor)) return { start: 0, end: anchor.text.length };
  if (
    ts.isVariableDeclaration(anchor) &&
    ts.isVariableDeclarationList(anchor.parent) &&
    ts.isVariableStatement(anchor.parent.parent) &&
    anchor.parent.declarations.length === 1
  ) {
    const statement = anchor.parent.parent;
    return { start: statement.getStart(file), end: statement.end };
  }
  if (isOverloadable(anchor))
    return {
      start: anchor.getStart(file),
      end: overloadGroup(anchor).tail.end,
    };
  return { start: anchor.getStart(file), end: anchor.end };
}
