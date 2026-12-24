// SPDX-License-Identifier: MIT
import ts from "typescript";
import { compare } from "../../identity.js";

/**
 * Asks for the type of each named class, interface and alias of a literal:
 * the default libraries' first, then file by file in the order of their
 * paths, top to bottom. The compiler orders a union's members by when it
 * first created each type, and which overload answers a call can follow that
 * order. By path it is the same in every program that holds the files,
 * whichever others it holds and whichever file led to them. Nothing is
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
  const files = program.getSourceFiles();
  const own = (file: ts.SourceFile) => !program.isSourceFileDefaultLibrary(file);
  for (const source of [
    ...files.filter((file) => !own(file)),
    ...files
      .filter(own)
      .sort((a, b) => compare(a.fileName, b.fileName)),
  ])
    source.statements.forEach(visit);
}
