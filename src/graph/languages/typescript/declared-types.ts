// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * Asks for the type of each named class, interface and alias of a literal, in
 * the program's file order and top to bottom. The compiler orders a union's
 * members by when it first created each type, and which overload answers a
 * call can follow that order; a program extracting one file must create its
 * named types in the order a program extracting them all does. Nothing is
 * inferred: a declared type's members are resolved when first asked for.
 *
 * Enums are left out: declaring one evaluates its members.
 */
export function declareNamedTypes(
  program: ts.Program,
  checker: ts.TypeChecker,
): void {
  const visit = (node: ts.Node): void => {
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      (ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type))
    ) {
      const symbol = node.name && checker.getSymbolAtLocation(node.name);
      if (symbol) checker.getDeclaredTypeOfSymbol(symbol);
    } else if (ts.isModuleDeclaration(node) || ts.isModuleBlock(node))
      ts.forEachChild(node, visit);
  };
  // program-reader: declared-types (scoped-readers.ts PROGRAM_READERS)
  for (const source of program.getSourceFiles())
    source.statements.forEach(visit);
}
