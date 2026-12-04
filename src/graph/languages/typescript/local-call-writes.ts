// SPDX-License-Identifier: MIT
import ts from "typescript";
import { bindingSpecifier, unwrap } from "./symbols.js";

type Scope = ts.SignatureDeclaration | ts.SourceFile;

function enclosingScope(node: ts.Node): Scope {
  for (let parent = node.parent; parent; parent = parent.parent)
    if (ts.isFunctionLike(parent) || ts.isSourceFile(parent)) return parent;
  return node.getSourceFile();
}

/** Tracks lexical writes in the file being extracted. */
export function localCallableGuard(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  scopedNames: ReadonlySet<string>,
  assignmentTarget: (node: ts.Node) => number,
) {
  let mutations: { writes: Set<ts.Symbol>; evalScopes: Set<Scope> } | undefined;

  function localMutations() {
    if (mutations) return mutations;
    const writes = new Set<ts.Symbol>();
    const evalScopes = new Set<Scope>();
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        let callee = unwrap(node.expression);
        while (ts.isExpressionWithTypeArguments(callee))
          callee = unwrap(callee.expression);
        if (ts.isIdentifier(callee) && callee.text === "eval")
          for (let scope = enclosingScope(node); !evalScopes.has(scope); ) {
            evalScopes.add(scope);
            if (ts.isSourceFile(scope)) break;
            scope = enclosingScope(scope);
          }
      }
      if (
        ts.isIdentifier(node) &&
        scopedNames.has(node.text) &&
        assignmentTarget(node)
      ) {
        const binding = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
        if (binding) writes.add(binding);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    return (mutations = { writes, evalScopes });
  }

  return (declaration: ts.Declaration, symbol: ts.Symbol): boolean => {
    if (declaration.getSourceFile() !== file) return false;
    const name = symbol.getName();
    const outer = checker.resolveName(
      name,
      file,
      ts.SymbolFlags.Alias | ts.SymbolFlags.Value,
      true,
    );
    if (outer && outer !== symbol && bindingSpecifier(outer)) return false;
    if (
      ts.isVariableDeclaration(declaration) &&
      declaration.parent.flags & ts.NodeFlags.Const
    )
      return true;
    const { writes, evalScopes } = localMutations();
    if (writes.has(symbol)) return false;
    if (!evalScopes.size) return true;

    // Direct eval can write the binding or introduce a shadow from inside
    // its owning function. A call in a disjoint function cannot do either.
    const scope = enclosingScope(declaration);
    return (
      !evalScopes.has(scope) &&
      // Sloppy-mode arguments can alias a same-named parameter.
      !(
        ts.isFunctionLike(scope) &&
        scope.parameters.some(
          (parameter) =>
            ts.isIdentifier(parameter.name) && parameter.name.text === name,
        )
      )
    );
  };
}
