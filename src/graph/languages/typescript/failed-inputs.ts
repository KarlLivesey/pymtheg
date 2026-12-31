// SPDX-License-Identifier: MIT
// What a type is read from: one step from a node to the nodes that decide its
// type, through names to their declarations. For what a type is, a class,
// interface or literal is itself; for what it holds, its members are followed.
import ts from "typescript";
import { identifiersNotNoted } from "./identifier-index.js";
import { implementsOverloads } from "./scoped-contained.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import {
  argumentParameters,
  parameterForArgument,
} from "./parameter-syntax.js";
import { namesTypeParameter, signaturesCalled } from "./overloads.js";

/**
 * The nodes one search may read. Far above any declaration graph measured;
 * a search that reaches it counts as having found something.
 */
const SEARCH_LIMIT = 200_000;

/**
 * The first answer `test` gives on the way from `start` through what `inputs`
 * says each node is read from. `answers` keeps them: null for a node that
 * leads to none.
 */
export function searchInputs<T>(
  start: ts.Node,
  answers: Map<ts.Node, T | null>,
  test: (node: ts.Node) => T | undefined,
  inputs: (node: ts.Node) => readonly ts.Node[],
  exhausted: () => T,
): T | undefined {
  const from = new Map<ts.Node, ts.Node | undefined>([[start, undefined]]);
  const pending = [start];
  for (let node; (node = pending.pop()); ) {
    if (from.size > SEARCH_LIMIT) return exhausted();
    const known = answers.get(node);
    if (known === null) continue;
    const found = known ?? test(node);
    if (found) {
      for (let at: ts.Node | undefined = node; at; at = from.get(at))
        answers.set(at, found);
      return found;
    }
    for (const input of [...inputs(node)].reverse())
      if (!from.has(input)) {
        from.set(input, node);
        pending.push(input);
      }
  }
  for (const node of from.keys()) answers.set(node, null);
  return undefined;
}

/** The type written on a declaration, in JavaScript also by JSDoc. */
export function writtenType(node: ts.Node): ts.TypeNode | undefined {
  const { type } = node as { type?: ts.TypeNode };
  if (type && ts.isTypeNode(type)) return type;
  if (!(node.flags & ts.NodeFlags.JavaScriptFile)) return undefined;
  return ts.isFunctionLike(node)
    ? ts.getJSDocReturnType(node)
    : ts.getJSDocType(node);
}

/** What a function without a written type returns, nested functions aside. */
export function returnedExpressions(fn: ts.SignatureDeclaration): ts.Node[] {
  const { body } = fn as { body?: ts.Node };
  // Callers of overloads get none of what their implementation returns.
  if (!body || implementsOverloads(fn)) return [];
  if (!ts.isBlock(body)) return [body];
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression)
      found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** The declarations a name stands for, its aliases followed. */
function declarationsNamed(checker: ts.TypeChecker, node: ts.Node) {
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias)
    symbol = checker.getAliasedSymbol(symbol);
  return symbol?.declarations ?? [];
}

/** The call a function is written in an argument of, also inside literals. */
export function callTaking(
  fn: ts.Node,
): ts.CallExpression | ts.NewExpression | undefined {
  let at = fn;
  while (
    ts.isParenthesizedExpression(at.parent) ||
    ts.isObjectLiteralExpression(at.parent) ||
    ts.isPropertyAssignment(at.parent) ||
    ts.isArrayLiteralExpression(at.parent) ||
    ts.isConditionalExpression(at.parent)
  )
    at = at.parent;
  const call = at.parent;
  return (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
    call.expression !== at
    ? call
    : undefined;
}

/**
 * The values assigned to a variable or field in its own file: they give its
 * type when none is written, and narrow a written union.
 */
function assignedTo(checker: ts.TypeChecker, node: ts.Node): ts.Node[] {
  const { name } = node as { name?: ts.Node };
  if (
    !name ||
    !ts.isIdentifier(name) ||
    !(
      ts.isPropertyDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isVariableDeclaration(node)
    )
  )
    return [];
  const symbol = checker.getSymbolAtLocation(name);
  return [...identifiersNotNoted(node.getSourceFile(), [name.text])].flatMap(
    (at) => {
      const left = ts.isPropertyAccessExpression(at.parent) ? at.parent : at;
      const write = left.parent;
      return ts.isBinaryExpression(write) &&
        write.left === left &&
        write.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        checker.getSymbolAtLocation(at) === symbol
        ? [write.right]
        : [];
    },
  );
}

/** The arguments a call's types depend on: a generic or overloaded callee's. */
function argumentsRead(
  checker: ts.TypeChecker,
  call: ts.CallExpression | ts.NewExpression,
): readonly ts.Expression[] {
  const signatures = signaturesCalled(checker, call).flat();
  return signatures.length > 1 ||
    signatures.some(({ typeParameters }) => typeParameters?.length)
    ? (call.arguments ?? [])
    : [];
}

/** An unannotated parameter: from the type its function is expected to have. */
function expectedParameter(
  checker: ts.TypeChecker,
  parameter: ts.ParameterDeclaration,
): ts.Node[] {
  const fn = parameter.parent;
  if (
    !ts.isArrowFunction(fn) &&
    !ts.isFunctionExpression(fn) &&
    !(ts.isMethodDeclaration(fn) && ts.isObjectLiteralExpression(fn.parent))
  )
    return [];
  const index = argumentParameters(fn).indexOf(parameter);
  const found: ts.Node[] = [];
  const call = callTaking(fn);
  if (call)
    found.push(
      call.expression,
      ...argumentsRead(checker, call).filter(
        (argument) => argument.pos > fn.pos || argument.end < fn.end,
      ),
    );
  const expected = ts.isMethodDeclaration(fn)
    ? checker
        .getContextualType(fn.parent as ts.ObjectLiteralExpression)
        ?.getProperty(fn.name.getText())
    : undefined;
  const type = ts.isMethodDeclaration(fn)
    ? expected && checker.getTypeOfSymbol(expected)
    : checker.getContextualType(fn);
  for (const part of type?.isUnion() ? type.types : type ? [type] : [])
    for (const { declaration } of part.getCallSignatures()) {
      const slot =
        declaration &&
        !ts.isJSDocSignature(declaration) &&
        parameterForArgument(declaration, index)?.type;
      if (slot) found.push(slot);
    }
  return found;
}

/** A destructured name: from its property, and what is taken apart. */
function destructured(
  checker: ts.TypeChecker,
  element: ts.BindingElement,
): ts.Node[] {
  const found: ts.Node[] = element.initializer ? [element.initializer] : [];
  const pattern = element.parent;
  const key = element.propertyName ?? element.name;
  if (ts.isObjectBindingPattern(pattern) && ts.isIdentifier(key))
    found.push(
      ...(checker
        .getPropertyOfType(checker.getTypeAtLocation(pattern), key.text)
        ?.declarations?.filter((declaration) => declaration !== element) ?? []),
    );
  found.push(pattern.parent);
  return found;
}

/**
 * What a declaration holds beside its own type: a class's, interface's or
 * literal's members and bases, a function's parameters and constraints, a
 * module's exports. A private member takes no part in what fits what.
 */
function contentsOf(checker: ts.TypeChecker, node: ts.Node): ts.Node[] {
  if (ts.isSourceFile(node) || ts.isModuleDeclaration(node)) {
    const symbol = (node as { symbol?: ts.Symbol }).symbol;
    return symbol
      ? checker
          .getExportsOfModule(symbol)
          .flatMap(({ declarations }) => declarations ?? [])
      : [];
  }
  if (ts.isObjectLiteralExpression(node)) return [...node.properties];
  if (ts.isTypeLiteralNode(node)) return [...node.members];
  if (ts.isClassLike(node) || ts.isInterfaceDeclaration(node))
    return [
      ...(node.typeParameters ?? []),
      ...(node.heritageClauses ?? []).flatMap(({ types }) => [...types]),
      ...[...node.members].filter(
        (member) =>
          !(member.name && ts.isPrivateIdentifier(member.name)) &&
          !(
            ts.getCombinedModifierFlags(member as ts.Declaration) &
            ts.ModifierFlags.Private
          ),
      ),
    ];
  return ts.isFunctionLike(node)
    ? [...(node.typeParameters ?? []), ...node.parameters]
    : [];
}

/**
 * The declarations that say all a type is and holds; undefined when they do
 * not, and its syntax is followed instead: `any`, a computed or instantiated
 * literal type, and `number`, which arithmetic on `any` gives.
 */
function declarationsOfType(
  checker: ts.TypeChecker,
  type: ts.Type,
  depth = 0,
): ts.Node[] | undefined {
  if (
    depth > 5 ||
    type.flags &
      (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NumberLike)
  )
    return undefined;
  const all = (parts: readonly ts.Type[]): ts.Node[] | undefined => {
    const found: ts.Node[] = [];
    for (const part of parts) {
      const nodes = declarationsOfType(checker, part, depth + 1);
      if (!nodes) return undefined;
      found.push(...nodes);
    }
    return found;
  };
  if (type.isUnionOrIntersection()) return all(type.types);
  if (type.flags & ts.TypeFlags.TypeParameter)
    return [...(type.symbol.declarations ?? [])];
  if (!(type.flags & ts.TypeFlags.Object))
    return type.flags & ts.TypeFlags.Instantiable ? undefined : [];
  const { objectFlags } = type as ts.ObjectType;
  const own = type.getSymbol()?.declarations ?? [];
  if (objectFlags & ts.ObjectFlags.Reference) {
    const held = all(checker.getTypeArguments(type as ts.TypeReference));
    return held && [...own, ...held];
  }
  if (objectFlags & ts.ObjectFlags.ClassOrInterface) return [...own];
  return objectFlags & ts.ObjectFlags.Anonymous &&
    !(objectFlags & ts.ObjectFlags.Instantiated) &&
    own.length
    ? [...own]
    : undefined;
}

/**
 * Where a value of a plain type is written with its type: the compiler makes
 * `string` of `keyof T & string` when it could not read `T`. What a call was
 * given or an operator read has no part in a plain result.
 */
function writtenAs(
  checker: ts.TypeChecker,
  node: ts.Expression,
): readonly ts.Node[] {
  if (ts.isIdentifier(node)) return declarationsNamed(checker, node);
  if (ts.isPropertyAccessExpression(node)) return [node.name];
  if (ts.isCallExpression(node)) {
    const { declaration } = checker.getResolvedSignature(node) ?? {};
    const written = declaration && writtenType(declaration);
    return written ? [written] : [];
  }
  return ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isParenthesizedExpression(node) ||
    ts.isConditionalExpression(node)
    ? inputsOf(checker, node, true)
    : [];
}

/**
 * The nodes that say what the type of `node` is and, at any depth, holds:
 * all that can decide whether one type fits another.
 */
export function heldBy(
  checker: ts.TypeChecker,
  node: ts.Node,
): readonly ts.Node[] {
  // A written type: each part of it can (a mapped type's keys too).
  if (ts.isTypeNode(node)) {
    const parts: ts.Node[] = [];
    ts.forEachChild(node, (child) => void parts.push(child));
    return parts;
  }
  if (ts.isExpression(node)) {
    const found = declarationsOfType(checker, checker.getTypeAtLocation(node));
    if (found && !found.length) return writtenAs(checker, node);
    // A literal's type is declared by the literal: its parts say the rest.
    if (found && !found.includes(node)) return found;
    // A member written without its owner's type parameters says it all.
    if (ts.isPropertyAccessExpression(node)) {
      const member = checker.getSymbolAtLocation(node.name)?.declarations?.[0];
      const written = member && writtenType(member);
      if (written && !namesTypeParameter(checker, written)) return [written];
    }
  }
  return [...inputsOf(checker, node, true), ...contentsOf(checker, node)];
}
/**
 * The nodes the type of `node` is read from. With `all`, also the type
 * arguments of classes and interfaces, which give their members' types but
 * do not say which members they have.
 */
export function inputsOf(
  checker: ts.TypeChecker,
  node: ts.Node,
  all: boolean,
): readonly ts.Node[] {
  // A whole module: its members are read from their own declarations.
  if (ts.isSourceFile(node)) return [];
  // `exports.x = value`, `this.x = value`: the declaration is the left side.
  if (
    ts.isBinaryExpression(node.parent) &&
    node.parent.left === node &&
    node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  )
    return [node.parent.right];
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
    return declarationsNamed(checker, node);
  if (ts.isPropertyAccessExpression(node)) return [node.name, node.expression];
  if (ts.isQualifiedName(node)) return [node.right, node.left];
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node))
    return [ts.isConstTypeReference(node.type) ? node.expression : node.type];
  if (ts.isSatisfiesExpression(node)) return [node.expression];
  if (ts.isCallExpression(node) && isDynamicImportCallee(node.expression))
    return [];
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    return [
      node.expression,
      ...(node.typeArguments ?? []),
      ...argumentsRead(checker, node),
    ];
  }
  if (ts.isTypeReferenceNode(node)) {
    const own =
      all ||
      declarationsNamed(checker, node.typeName).some(ts.isTypeAliasDeclaration);
    return [node.typeName, ...(own ? (node.typeArguments ?? []) : [])];
  }
  if (ts.isFunctionLike(node)) {
    const written = writtenType(node);
    return [
      ...(written ? [written] : returnedExpressions(node)),
      ...(all &&
      (ts.isFunctionTypeNode(node) ||
        ts.isArrowFunction(node) ||
        ts.isFunctionExpression(node))
        ? node.parameters.flatMap(({ type }) => type ?? [])
        : []),
    ];
  }
  if (ts.isBindingElement(node)) return destructured(checker, node);
  if (ts.isShorthandPropertyAssignment(node))
    return checker.getShorthandAssignmentValueSymbol(node)?.declarations ?? [];
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (ts.isBinaryExpression(node))
    return node.operatorToken.kind === ts.SyntaxKind.CommaToken ||
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken
      ? [node.right]
      : [node.left, node.right];
  const written = writtenType(node);
  if (written)
    return ts.isUnionTypeNode(written)
      ? [written, ...assignedTo(checker, node)]
      : [written];
  const { initializer } = node as { initializer?: ts.Expression };
  if (initializer && !ts.isStatement(node)) return [initializer];
  if (ts.isParameter(node)) return expectedParameter(checker, node);
  if (ts.isVariableDeclaration(node)) {
    const loop = node.parent.parent;
    return ts.isForOfStatement(loop) || ts.isForInStatement(loop)
      ? [loop.expression]
      : assignedTo(checker, node);
  }
  if (ts.isPropertyDeclaration(node)) return assignedTo(checker, node);
  if (ts.isExportAssignment(node)) return [node.expression];
  // Members are read from their own declarations; a body gives no type.
  if (
    ts.isStatement(node) ||
    ts.isClassLike(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isObjectLiteralExpression(node)
  )
    return [];
  const parts: ts.Node[] = [];
  ts.forEachChild(node, (child) => void parts.push(child));
  return parts;
}
