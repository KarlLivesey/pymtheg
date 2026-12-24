// SPDX-License-Identifier: MIT
// What a name stands for that can lead to a function with an untyped
// parameter: through imports, objects that hold it by a name, and modules and
// namespaces as a whole (`import * as all`).
import ts from "typescript";
import type { Extraction } from "./extract-context.js";
import type { Settled } from "./handed-extract.js";
import type { Place } from "./handed-facts.js";
import { isImporting } from "./handed-names.js";
import { isDynamicImportCallee } from "./import-syntax.js";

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
  const { checker } = ex;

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
  /** What a module exports, with all that the modules in it do. */
  function placesIn(module: ts.Symbol, seen = new Set<ts.Symbol>()): Place[] {
    if (seen.has(module)) return [];
    seen.add(module);
    // `module.exports = …`, `export = …`: what the module is as a whole.
    const itself = module.exports?.get(ts.InternalSymbolName.ExportEquals);
    return [...checker.getExportsOfModule(module), itself].flatMap((symbol) => {
      const thing = thingOf(symbol);
      if (!thing) return [];
      return "place" in thing ? [thing.place] : placesIn(thing.module, seen);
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
    return thing && "module" in thing ? placesIn(thing.module) : [];
  }

  return { heldBy, namesIn, placesIn, thingOf };
}
