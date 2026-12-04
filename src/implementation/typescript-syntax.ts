// SPDX-License-Identifier: MIT
// Symbol, span and CommonJS name helpers shared by every observation phase.
import ts from "typescript";
import { type TsObservation } from "./typescript-observation.js";

// The pinned TypeScript binder keeps CommonJS source-module symbols here;
// getSymbolAtLocation(SourceFile) exposes only ES module symbols.
export function sourceModule(obs: TsObservation, file: ts.SourceFile) {
  return (
    obs.checker.getSymbolAtLocation(file) ??
    (file as ts.SourceFile & { symbol?: ts.Symbol }).symbol
  );
}

function defaultExportSymbol(obs: TsObservation, node: ts.ExportAssignment) {
  const module = obs.checker.getSymbolAtLocation(node.getSourceFile());
  return module
    ? obs.checker.getExportsOfModule(module).find((s) => s.name === "default")
    : undefined;
}

export function symbolAt(
  obs: TsObservation,
  node: ts.Node,
): ts.Symbol | undefined {
  const checker = obs.checker;
  const symbol =
    ts.isIdentifier(node) &&
    ts.isShorthandPropertyAssignment(node.parent) &&
    node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent)
      : (checker.getSymbolAtLocation(node) ??
        ((ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node)) &&
        !node.name
          ? checker.getTypeAtLocation(node).getSymbol()
          : undefined) ??
        (ts.isExportAssignment(node)
          ? defaultExportSymbol(obs, node)
          : undefined) ??
        (ts.isElementAccessExpression(node)
          ? checker
              .getTypeAtLocation(node.expression)
              .getProperty(literalKey(obs, node.argumentExpression) ?? "")
          : undefined));
  return symbol && symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol)
    : symbol;
}

export function span(node: ts.Node, file: ts.SourceFile) {
  return {
    file: file.fileName.slice(1),
    start: node.getStart(file),
    end: node.end,
  };
}

export function print(obs: TsObservation, node: ts.Node, file: ts.SourceFile) {
  return obs.printer.printNode(ts.EmitHint.Unspecified, node, file);
}

export function unwrap(value: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(value)) value = value.expression;
  return value;
}

export function literalKey(
  obs: TsObservation,
  node: ts.Expression,
): string | undefined {
  const type = obs.checker.getTypeAtLocation(node);
  return type.isStringLiteral() || type.isNumberLiteral()
    ? String(type.value)
    : ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
      ? node.text
      : undefined;
}

/** Resolves a module specifier against the captured virtual project. */
export function resolveModule(
  obs: TsObservation,
  specifier: string,
  containingFile: string,
) {
  return ts.resolveModuleName(
    specifier,
    containingFile,
    obs.program.getCompilerOptions(),
    obs.host,
  ).resolvedModule;
}

export function dynamicImportTarget(
  obs: TsObservation,
  node: ts.Node,
): string | undefined {
  if (
    !ts.isCallExpression(node) ||
    node.expression.kind !== ts.SyntaxKind.ImportKeyword ||
    !node.arguments[0] ||
    !ts.isStringLiteralLike(node.arguments[0])
  )
    return;
  return resolveModule(
    obs,
    node.arguments[0].text,
    node.getSourceFile().fileName,
  )?.resolvedFileName;
}

export function writesModuleExportsMember(node: ts.Expression): boolean {
  let receiver = unwrap(node);
  while (
    ts.isPropertyAccessExpression(receiver) ||
    ts.isElementAccessExpression(receiver)
  ) {
    receiver = unwrap(receiver.expression);
    if (commonjsName(receiver, receiver, true) === "") return true;
  }
  return false;
}

export function commonjsName(
  left: ts.Node,
  value: ts.Node,
  exportKey = false,
): string | null {
  const parts: string[] = [];
  let current = left;
  while (
    ts.isPropertyAccessExpression(current) ||
    ts.isElementAccessExpression(current)
  ) {
    if (ts.isPropertyAccessExpression(current)) parts.push(current.name.text);
    else if (
      current.argumentExpression &&
      ts.isStringLiteral(current.argumentExpression)
    )
      parts.push(current.argumentExpression.text);
    else return null;
    current = current.expression;
  }
  if (!ts.isIdentifier(current)) return null;
  parts.push(current.text);
  parts.reverse();
  if (parts[0] === "exports" && parts.length > 1)
    return parts.slice(1).join(".");
  if (parts[0] !== "module" || parts[1] !== "exports") return null;
  if (parts.length > 2) return parts.slice(2).join(".");
  return exportKey
    ? ""
    : ts.isFunctionExpression(value) && value.name
      ? value.name.text
      : "default";
}

/** True for a `require("specifier")` call with one string-literal argument. */
export function isRequireCall(node: ts.Node): boolean {
  return (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "require" &&
    node.arguments.length === 1 &&
    ts.isStringLiteral(node.arguments[0]!)
  );
}
