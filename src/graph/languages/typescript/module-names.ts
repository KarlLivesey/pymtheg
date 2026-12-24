// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";

/**
 * Every module a parsed file names with a literal, in the places the compiler
 * reads one: imports and exports, `import x = require(…)`, `import(…)` and
 * `require(…)` calls, and `import(…)` types, in JavaScript also in JSDoc.
 */
export function moduleNames(file: ts.SourceFile): string[] {
  const found: string[] = [];
  const pending: ts.Node[] = [file];
  for (let node; (node = pending.pop()); ) {
    if (ts.isStringLiteralLike(node) && namesModule(node))
      found.push(node.text);
    ts.forEachChild(node, (child) => void pending.push(child));
    pending.push(...((node as { jsDoc?: ts.Node[] }).jsDoc ?? []));
  }
  return found;
}

function namesModule(literal: ts.StringLiteralLike): boolean {
  const { parent } = literal;
  if (ts.isCallExpression(parent))
    return (
      parent.arguments[0] === literal &&
      (isDynamicImportCallee(parent.expression) ||
        (ts.isIdentifier(parent.expression) &&
          parent.expression.text === "require"))
    );
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent))
  );
}
