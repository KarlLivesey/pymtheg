// SPDX-License-Identifier: MIT
import ts from "typescript";
import { compare } from "../../identity.js";

/**
 * Asks for the type of each named class, interface and alias of a literal:
 * the default libraries' first, then file by file in the order of their
 * paths, top to bottom. The compiler orders a union's members by when it
 * first created each type, and which overload answers a call can follow that
 * order. By path, two of these types stand in the same order in every program
 * that holds both, whichever others it holds and whichever file led to them.
 * Nothing is inferred: a declared type's members are resolved when first
 * asked for.
 *
 * To create an interface without type parameters the compiler first creates
 * those it extends (`isThislessInterface`), which would then follow the path
 * of whoever extends them. So these come after all others, and each after
 * the ones it extends.
 *
 * Not covered: a type declared in several files, whose place is that of the
 * first one the program holds; interfaces that extend in a circle, or extend
 * one that does, which come last, by path alone; enums, as declaring one
 * evaluates its members; types without a declared name, which are created
 * when first asked for; and the interface of a constant that a module gives
 * out by `export =`, where an import of all of it (`import * as`) asks for the
 * constant's type.
 */
export function declareNamedTypes(
  program: ts.Program,
  checker: ts.TypeChecker,
): void {
  // program-reader: declared-types (scoped-readers.ts PROGRAM_READERS)
  const files = program.getSourceFiles();
  const library = (file: ts.SourceFile) =>
    program.isSourceFileDefaultLibrary(file);
  declareInOrder(files.filter(library), checker);
  declareInOrder(
    files
      .filter((file) => !library(file))
      .sort((a, b) => compare(a.fileName, b.fileName)),
    checker,
  );
}

function declareInOrder(
  files: readonly ts.SourceFile[],
  checker: ts.TypeChecker,
): void {
  const seen = new Set<ts.Symbol>();
  const extending: ts.Symbol[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isInterfaceDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      (ts.isTypeAliasDeclaration(node) && ts.isTypeLiteralNode(node.type))
    ) {
      const symbol = node.name && checker.getSymbolAtLocation(node.name);
      if (!symbol || seen.has(symbol)) return;
      seen.add(symbol);
      if (createsBases(symbol)) extending.push(symbol);
      else checker.getDeclaredTypeOfSymbol(symbol);
    } else if (ts.isModuleDeclaration(node) || ts.isModuleBlock(node))
      ts.forEachChild(node, visit);
  };
  for (const file of files) file.statements.forEach(visit);
  for (const symbol of basesFirst(extending, checker))
    checker.getDeclaredTypeOfSymbol(symbol);
}

const interfacesOf = (symbol: ts.Symbol) =>
  symbol.declarations?.filter(ts.isInterfaceDeclaration) ?? [];

/** Whether the compiler creates what a type extends along with it. */
function createsBases(symbol: ts.Symbol): boolean {
  if (symbol.flags & ts.SymbolFlags.Class) return false;
  const declarations = interfacesOf(symbol);
  return (
    declarations.some(({ heritageClauses }) => heritageClauses?.length) &&
    !declarations.some(({ typeParameters }) => typeParameters?.length)
  );
}

/** Interfaces in levels, each in the order given: those that extend none of
 * the others, those that extend only these, and so on. */
function basesFirst(
  symbols: readonly ts.Symbol[],
  checker: ts.TypeChecker,
): ts.Symbol[] {
  const place = new Map(symbols.map((symbol, at) => [symbol, at]));
  const extendedBy = new Map<ts.Symbol, ts.Symbol[]>();
  const waitsFor = new Map<ts.Symbol, number>();
  for (const symbol of symbols) {
    const bases = new Set<ts.Symbol>();
    for (const { heritageClauses = [] } of interfacesOf(symbol))
      for (const { expression } of heritageClauses.flatMap(({ types }) => [
        ...types,
      ])) {
        const named = checker.getSymbolAtLocation(expression);
        const base =
          named && named.flags & ts.SymbolFlags.Alias
            ? checker.getAliasedSymbol(named)
            : named;
        if (base && place.has(base)) bases.add(base);
      }
    waitsFor.set(symbol, bases.size);
    for (const base of bases) {
      const users = extendedBy.get(base);
      if (users) users.push(symbol);
      else extendedBy.set(base, [symbol]);
    }
  }
  const ordered = new Set<ts.Symbol>();
  let level = symbols.filter((symbol) => !waitsFor.get(symbol));
  while (level.length) {
    const next: ts.Symbol[] = [];
    for (const symbol of level) {
      ordered.add(symbol);
      for (const user of extendedBy.get(symbol) ?? []) {
        const left = waitsFor.get(user)! - 1;
        waitsFor.set(user, left);
        if (!left) next.push(user);
      }
    }
    level = next.sort((a, b) => place.get(a)! - place.get(b)!);
  }
  return [...ordered, ...symbols.filter((symbol) => !ordered.has(symbol))];
}
