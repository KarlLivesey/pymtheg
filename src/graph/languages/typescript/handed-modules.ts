// SPDX-License-Identifier: MIT
// Modules a file has as a whole (`import * as all`, `await import("…")`,
// `require("…")`): what else it does than read a member by name can use any
// function they export, by a call that no name shows.
import { posix } from "node:path";
import ts from "typescript";
import type { Extraction } from "./extract-context.js";
import type { Place } from "./handed-facts.js";
import { isImporting } from "./handed-names.js";
import { identifiersNamed } from "./identifier-index.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { fromVirtual, toVirtual } from "./project.js";

/** A module loaded by a call: `import("…")` or `require("…")`. */
export const isLoad = (node: ts.CallExpression): boolean =>
  !!node.arguments.length &&
  (isDynamicImportCallee(node.expression) ||
    (ts.isIdentifier(node.expression) && node.expression.text === "require"));

export function wholeModules(
  ex: Extraction,
  /** Where a declaration is, when it is a function that is followed or an
   * object that holds some. */
  placeOf: (declaration: ts.Node | undefined) => Place | undefined,
) {
  const { checker, file, program } = ex;

  /** What a module exports, by name; of a module in it, all it has. */
  function exportedOf(
    module: ts.Symbol,
    seen = new Set<ts.Symbol>(),
  ): [name: string, place: Place][] {
    if (seen.has(module)) return [];
    seen.add(module);
    return checker.getExportsOfModule(module).flatMap((exported) => {
      const symbol =
        exported.flags & ts.SymbolFlags.Alias
          ? checker.getAliasedSymbol(exported)
          : exported;
      if (symbol.flags & ts.SymbolFlags.ValueModule)
        return inCheckout(symbol)
          ? exportedOf(symbol, seen).map(([, place]): [string, Place] => [
              exported.name,
              place,
            ])
          : [];
      const place = placeOf(symbol.declarations?.[0]);
      return place ? [[exported.name, place]] : [];
    });
  }
  const inCheckout = ({ valueDeclaration: source }: ts.Symbol) =>
    !!source &&
    ts.isSourceFile(source) &&
    !source.isDeclarationFile &&
    ex.inCheckout(source);

  /** What a name can use that stands for a module as a whole. */
  function heldBy(name: ts.Identifier): Place[] {
    if (
      isImporting(name) ||
      (ts.isPropertyAccessExpression(name.parent) &&
        name.parent.expression === name)
    )
      return [];
    const symbol = checker.getSymbolAtLocation(name);
    const module =
      symbol && symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    return module && inCheckout(module)
      ? exportedOf(module).map(([, place]) => place)
      : [];
  }

  /** What a load can use, but for members read by their names from a module
   * whose type is known: those are uses like any other. */
  function loadedBy(load: ts.CallExpression): Place[] {
    const names = takenFrom(load);
    if (names?.length === 0) return [];
    return modulesOf(load.arguments[0]!).flatMap((source) => {
      const module = checker.getSymbolAtLocation(source);
      if (!module || !inCheckout(module)) return [];
      return exportedOf(module).flatMap(([name, place]) =>
        !names || names.includes(name) ? [place] : [],
      );
    });
  }
  /** The names a load's module is read by, undefined where that is not all
   * that is done with it. */
  function takenFrom(load: ts.CallExpression): string[] | undefined {
    let at: ts.Node = load;
    let awaited = !isDynamicImportCallee(load.expression);
    for (; ; at = at.parent)
      if (ts.isAwaitExpression(at.parent)) awaited = true;
      else if (
        !ts.isParenthesizedExpression(at.parent) &&
        !ts.isAsExpression(at.parent) &&
        !ts.isNonNullExpression(at.parent)
      )
        break;
    const user = at.parent;
    if (ts.isExpressionStatement(user)) return [];
    if (!awaited) return undefined;
    const typed = !(checker.getTypeAtLocation(at).flags & ts.TypeFlags.Any);
    if (ts.isPropertyAccessExpression(user))
      return typed ? [] : [user.name.text];
    if (!ts.isVariableDeclaration(user)) return undefined;
    if (ts.isIdentifier(user.name)) {
      const onlyRead = identifiersNamed(file, [user.name.text]).every(
        (name) =>
          name === user.name ||
          (ts.isPropertyAccessExpression(name.parent) &&
            name.parent.expression === name),
      );
      return typed && onlyRead ? [] : undefined;
    }
    if (!ts.isObjectBindingPattern(user.name)) return undefined;
    const names: string[] = [];
    for (const element of user.name.elements) {
      const name = element.propertyName ?? element.name;
      if (element.dotDotDotToken || !ts.isIdentifier(name)) return undefined;
      const symbol = checker.getSymbolAtLocation(element.name);
      // In a JavaScript file `require` imports the name itself.
      if (!symbol || !(symbol.flags & ts.SymbolFlags.Alias))
        names.push(name.text);
    }
    return names;
  }
  /** The files a specifier can name: of a pattern, those that fit. */
  function modulesOf(specifier: ts.Expression): ts.SourceFile[] {
    if (ts.isStringLiteralLike(specifier)) {
      const { path } = ex.specifierResolution(specifier);
      const source =
        path === undefined ? undefined : program.getSourceFile(toVirtual(path));
      return source ? [source] : [];
    }
    if (!ts.isTemplateExpression(specifier)) return [];
    const { head, templateSpans } = specifier;
    if (!/^\.\.?\//.test(head.text)) return [];
    const start = posix.join(posix.dirname(file.fileName), head.text);
    const stem = (path: string) => path.replace(/\.[cm]?[jt]sx?$/, "");
    const end = stem(templateSpans.at(-1)!.literal.text);
    return program.getSourceFiles().filter((source) => {
      const path = source.fileName;
      return (
        path.startsWith(start) &&
        (path.endsWith(end) || stem(path).endsWith(end)) &&
        fromVirtual(path) !== undefined
      );
    });
  }
  return { exportedOf, heldBy, loadedBy };
}
