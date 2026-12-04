// SPDX-License-Identifier: MIT
import ts from "typescript";
import { unwrap } from "./symbols.js";

export function staticName(node: ts.Node): string | undefined {
  if (ts.isComputedPropertyName(node)) return literalKey(node.expression);
  return ts.isIdentifier(node) ||
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node)
    ? node.text
    : undefined;
}

export const literalKey = (node: ts.Expression): string | undefined =>
  ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
    ? node.text
    : undefined;

interface PropertyWrite {
  receivers: readonly ts.Expression[];
  key: string | undefined;
  /** Literal Object.assign sources may establish exactly which keys are written. */
  assigned?: readonly ts.Expression[];
}

export function propertyWrite(
  node: ts.Node,
  isWrite: (node: ts.Node) => number,
  writtenKey: (node: ts.Expression) => string | undefined = literalKey,
): PropertyWrite | undefined {
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    if (!isWrite(node) && !ts.isDeleteExpression(node.parent)) return undefined;
    return {
      receivers: [node.expression],
      key: ts.isPropertyAccessExpression(node)
        ? node.name.text
        : literalKey(node.argumentExpression),
    };
  }
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression)
  )
    return undefined;
  const { expression, name } = node.expression;
  const target = node.arguments[0];
  if (!target || !ts.isIdentifier(expression)) return undefined;
  const reflectSet = expression.text === "Reflect" && name.text === "set";
  if (
    reflectSet ||
    (expression.text === "Object" && name.text === "defineProperty")
  ) {
    const key = node.arguments[1] && writtenKey(node.arguments[1]);
    const receiver = reflectSet && node.arguments[3];
    return { receivers: receiver ? [target, receiver] : [target], key };
  }
  if (expression.text !== "Object") return undefined;
  if (name.text === "assign")
    return {
      receivers: [target],
      key: undefined,
      assigned: node.arguments.slice(1),
    };
  if (name.text === "defineProperties" || name.text === "setPrototypeOf")
    return { receivers: [target], key: undefined };
  return undefined;
}

export function propertyWriteKeys(
  write: PropertyWrite,
): (string | undefined)[] {
  if (!write.assigned) return [write.key];
  const keys: (string | undefined)[] = [];
  for (const source of write.assigned) {
    const value = unwrap(source);
    if (!ts.isObjectLiteralExpression(value)) return [undefined];
    for (const property of value.properties)
      keys.push(
        ts.isSpreadAssignment(property) ? undefined : staticName(property.name),
      );
  }
  return keys;
}

export function collectProducerWrites(
  program: ts.Program,
  checker: ts.TypeChecker,
  isWrite: (node: ts.Node) => number,
) {
  function writtenKey(expression: ts.Expression): string | undefined {
    const key = unwrap(expression);
    if (!ts.isIdentifier(key)) return literalKey(key);
    let symbol = checker.getSymbolAtLocation(key);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (
      declaration &&
      symbol?.declarations?.length === 1 &&
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer
    )
      return literalKey(unwrap(declaration.initializer));
    return undefined;
  }

  const bindings = new Map<ts.Symbol, (ts.Expression | null)[]>();
  const properties = new Map<string, Set<ts.Expression>>();
  const openProperties = new Set<ts.Expression>();
  const addProperty = (name: string, target: ts.Expression) => {
    const previous = properties.get(name);
    if (previous) previous.add(target);
    else properties.set(name, new Set([target]));
  };
  const addProperties = (target: ts.Expression) => {
    openProperties.add(target);
    for (const member of checker.getPropertiesOfType(
      checker.getTypeAtLocation(target),
    ))
      addProperty(member.getName(), target);
  };
  const scan = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isWrite(node)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      if (symbol) {
        const assignment = node.parent;
        const value =
          ts.isBinaryExpression(assignment) &&
          assignment.left === node &&
          assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
            ? assignment.right
            : null;
        const previous = bindings.get(symbol);
        if (previous) previous.push(value);
        else bindings.set(symbol, [value]);
      }
    } else {
      const write = propertyWrite(node, isWrite, writtenKey);
      if (write)
        for (const written of write.receivers) {
          if (write.key === undefined) addProperties(written);
          else addProperty(write.key, written);
        }
    }
    ts.forEachChild(node, scan);
  };
  // program-reader: object-producers (scoped.ts PROGRAM_READERS)
  for (const file of program.getSourceFiles())
    if (!file.isDeclarationFile) scan(file);
  return { bindings, properties, openProperties };
}
