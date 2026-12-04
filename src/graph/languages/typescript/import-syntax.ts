// SPDX-License-Identifier: MIT
import ts from "typescript";

export function isDeferredImportCallee(node: ts.Node): boolean {
  return (
    ts.isMetaProperty(node) &&
    node.keywordToken === ts.SyntaxKind.ImportKeyword &&
    node.name.text === "defer"
  );
}

export function isDynamicImportCallee(node: ts.Node): boolean {
  return (
    node.kind === ts.SyntaxKind.ImportKeyword || isDeferredImportCallee(node)
  );
}
