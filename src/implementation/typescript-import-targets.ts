// SPDX-License-Identifier: MIT
// Labels and classifies the target of a call, type or reference that did not
// resolve to a captured declaration, including the import it came through.
import ts from "typescript";
import { type TsObservation } from "./typescript-observation.js";
import {
  dynamicImportTarget,
  print,
  resolveModule,
} from "./typescript-syntax.js";

const builtinNames = new Set([
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "AggregateError",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "Array",
  "Object",
  "String",
  "Number",
  "Boolean",
  "BigInt",
  "Symbol",
  "RegExp",
  "Date",
  "Math",
  "JSON",
  "Reflect",
  "Proxy",
  "Intl",
  "console",
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "encodeURIComponent",
  "decodeURIComponent",
  "undefined",
]);

export function targetLabel(
  obs: TsObservation,
  node: ts.Node,
  file: ts.SourceFile,
): string {
  if (ts.isPropertyAccessExpression(node))
    return (
      targetLabel(obs, node.expression, file) +
      (node.questionDotToken ? "?." : ".") +
      node.name.getText(file)
    );
  if (ts.isQualifiedName(node))
    return targetLabel(obs, node.left, file) + "." + node.right.getText(file);
  return print(obs, node, file)
    .replace(/\r?\n[ \t]*/g, " ")
    .trim();
}

export function targetKind(
  obs: TsObservation,
  expression: ts.Node,
  resolved: string | null,
): "project" | "builtin" | "external-package" | "local-binding" | "unknown" {
  if (resolved) return "project";
  let root = expression;
  while (
    ts.isPropertyAccessExpression(root) ||
    ts.isElementAccessExpression(root) ||
    ts.isQualifiedName(root)
  )
    root = ts.isQualifiedName(root) ? root.left : root.expression;
  const symbol = obs.checker.getSymbolAtLocation(root);
  for (const declaration of symbol?.declarations ?? []) {
    let parent: ts.Node | undefined = declaration;
    while (
      parent &&
      !ts.isImportDeclaration(parent) &&
      !ts.isSourceFile(parent)
    )
      parent = parent.parent;
    if (
      parent &&
      ts.isImportDeclaration(parent) &&
      ts.isStringLiteral(parent.moduleSpecifier)
    )
      return parent.moduleSpecifier.text.startsWith(".")
        ? "unknown"
        : "external-package";
  }
  if (
    symbol?.declarations?.some((d) =>
      obs.virtual.has(d.getSourceFile().fileName),
    )
  )
    return "local-binding";
  return ts.isIdentifier(root) && builtinNames.has(root.text)
    ? "builtin"
    : "unknown";
}

/** The imported module and member an expression reads or writes, if any. */
export function importedTarget(
  obs: TsObservation,
  expression: ts.Node,
  writing = false,
  importedSymbol?: ts.Symbol,
) {
  const dynamic = writing ? dynamicImportTarget(obs, expression) : undefined;
  if (dynamic) return { file: dynamic.slice(1), name: "*" };
  let root = expression,
    name: string | undefined,
    defaultMember = false;
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression)
  ) {
    root = expression.expression;
    name = expression.name.text;
  } else if (
    ts.isQualifiedName(expression) &&
    ts.isIdentifier(expression.left)
  ) {
    root = expression.left;
    name = expression.right.text;
  }
  if (!ts.isIdentifier(root)) return undefined;
  const symbol = importedSymbol ?? obs.checker.getSymbolAtLocation(root);
  if (!writing && symbol && obs.mutated.has(symbol)) return undefined;
  let binding: ts.Node | undefined;
  for (const d of symbol?.declarations ?? []) {
    if (ts.isImportSpecifier(d) && name === undefined) {
      name = (d.propertyName ?? d.name).text;
      binding = d;
      break;
    }
    if (ts.isImportClause(d) && (name === undefined || writing) && d.name) {
      defaultMember = writing;
      name = "default";
      binding = d;
      break;
    }
    if (ts.isNamespaceImport(d) && (name !== undefined || writing)) {
      if (name === undefined) name = "*";
      binding = d;
      break;
    }
  }
  if (!binding || name === undefined) return undefined;
  while (binding && !ts.isImportDeclaration(binding)) binding = binding.parent;
  if (!binding || !ts.isStringLiteral(binding.moduleSpecifier))
    return undefined;
  const resolved = resolveModule(
    obs,
    binding.moduleSpecifier.text,
    expression.getSourceFile().fileName,
  );
  return resolved
    ? {
        file: resolved.resolvedFileName.slice(1),
        name,
        ...(defaultMember ? { memberObject: true as const } : {}),
      }
    : undefined;
}
