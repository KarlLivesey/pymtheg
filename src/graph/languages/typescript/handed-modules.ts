// SPDX-License-Identifier: MIT
// Modules a file has as a whole (`import * as all`, `await import("…")`,
// `require("…")`): what else it does than read a member by name can use any
// function they export, by a call that no name shows.
import { posix } from "node:path";
import ts from "typescript";
import type { Extraction } from "./extract-context.js";
import type { Settled } from "./handed-extract.js";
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

/** What a name can stand for that is followed: a function or an object that
 * holds some, or a module or namespace as a whole. */
export type Thing = Found | { module: ts.Symbol };
/** A function that is followed, or an object that holds some. */
export interface Found {
  place: Place;
  fn?: Settled;
}
export type WholeModules = ReturnType<typeof wholeModules>;
/** The names a module shows such things under, those in it included. */
const namesOf = new WeakMap<ts.Symbol, ReadonlySet<string>>();
const noNames: ReadonlySet<string> = new Set();

export function wholeModules(
  ex: Extraction,
  foundAt: (declaration: ts.Node | undefined) => Found | undefined,
) {
  const { checker, file, program } = ex;

  /** What a symbol is past its imports; undefined where that is not known. */
  function behind(symbol: ts.Symbol): ts.Symbol | undefined {
    const target =
      symbol.flags & ts.SymbolFlags.Alias
        ? checker.getAliasedSymbol(symbol)
        : symbol;
    return checker.isUnknownSymbol(target) ? undefined : target;
  }
  /** What a symbol stands for, also as a property of an object that takes it
   * from a name (`module.exports = { run }`). */
  function thingOf(
    symbol: ts.Symbol | undefined,
    seen = new Set<ts.Symbol>(),
  ): Thing | undefined {
    const target = symbol && behind(symbol);
    if (!target || seen.has(target)) return undefined;
    seen.add(target);
    for (const declaration of target.declarations ?? []) {
      const found = foundAt(declaration);
      if (found) return found;
    }
    if (target.flags & ts.SymbolFlags.ValueModule)
      return isCheckoutModule(target) ? { module: target } : undefined;
    const [declaration] = target.declarations ?? [];
    if (!declaration) return undefined;
    if (ts.isShorthandPropertyAssignment(declaration))
      return thingOf(
        checker.getShorthandAssignmentValueSymbol(declaration),
        seen,
      );
    const value = ts.isPropertyAssignment(declaration)
      ? declaration.initializer
      : ts.isBinaryExpression(declaration)
        ? declaration.right
        : ts.isPropertyAccessExpression(declaration) &&
            ts.isBinaryExpression(declaration.parent)
          ? declaration.parent.right
          : undefined;
    if (!value) return undefined;
    if (ts.isIdentifier(value) || ts.isPropertyAccessExpression(value))
      return thingOf(checker.getSymbolAtLocation(value), seen);
    if (ts.isCallExpression(value) && isLoad(value)) {
      const module = checker.getSymbolAtLocation(value.arguments[0]!);
      return module && thingOf(module, seen);
    }
    return undefined;
  }
  /** What a module exports, by name; of a module in it, all it has. */
  function exportedOf(
    module: ts.Symbol,
    seen = new Set<ts.Symbol>(),
  ): [name: string, place: Place][] {
    if (seen.has(module)) return [];
    seen.add(module);
    const all = checker
      .getExportsOfModule(module)
      .map((symbol): [string, ts.Symbol] => [symbol.name, symbol]);
    // `module.exports = …`, `export = …`: what the module is as a whole.
    const itself = module.exports?.get(ts.InternalSymbolName.ExportEquals);
    if (itself) all.push(["default", itself]);
    return all.flatMap(([name, symbol]) => {
      const thing = thingOf(symbol);
      if (!thing) return [];
      if ("place" in thing) return [[name, thing.place]];
      return exportedOf(thing.module, seen).map(([, place]): [string, Place] => [
        name,
        place,
      ]);
    });
  }
  /** The names under which it, and the modules in it, show such things. */
  function namesIn(module: ts.Symbol): ReadonlySet<string> {
    const known = namesOf.get(module);
    if (known) return known;
    namesOf.set(module, noNames);
    const names = new Set<string>();
    for (const symbol of checker.getExportsOfModule(module)) {
      const thing = thingOf(symbol);
      if (!thing) continue;
      if ("module" in thing) {
        const inner = namesIn(thing.module);
        if (!inner.size) continue;
        for (const name of inner) names.add(name);
      }
      names.add(symbol.name);
    }
    const itself = module.exports?.get(ts.InternalSymbolName.ExportEquals);
    if (itself && thingOf(itself)) names.add("default");
    namesOf.set(module, names);
    return names;
  }
  /** A module read as source, or a namespace in one. */
  const isCheckoutModule = ({ declarations }: ts.Symbol) =>
    !!declarations?.some(
      (declaration) =>
        !declaration.getSourceFile().isDeclarationFile &&
        ex.inCheckout(declaration),
    );

  /** What a name can use that stands for a module as a whole. */
  function heldBy(name: ts.Identifier): Place[] {
    if (
      isImporting(name) ||
      ts.isTypeQueryNode(name.parent) ||
      ts.isQualifiedName(name.parent) ||
      (ts.isPropertyAccessExpression(name.parent) &&
        name.parent.expression === name)
    )
      return [];
    const thing = thingOf(checker.getSymbolAtLocation(name));
    return thing && "module" in thing
      ? exportedOf(thing.module).map(([, place]) => place)
      : [];
  }

  /** What a load can use, but for members read by their names from a module
   * whose type is known: those are uses like any other. */
  function loadedBy(load: ts.CallExpression): Place[] {
    const names = takenFrom(load);
    if (names?.length === 0) return [];
    return modulesOf(load.arguments[0]!).flatMap((source) => {
      const module = checker.getSymbolAtLocation(source);
      if (!module || !isCheckoutModule(module)) return [];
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
  return { behind, exportedOf, heldBy, loadedBy, namesIn, takenFrom, thingOf };
}
