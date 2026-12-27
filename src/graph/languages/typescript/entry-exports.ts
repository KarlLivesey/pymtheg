// SPDX-License-Identifier: MIT
// What the source of a package's entry exports, for the files that import it
// where the entry itself is not there (entry-sources.ts).
import ts from "typescript";
import { anchorOf } from "./symbols-anchor.js";

/** The one declaration of each name that a file exports, through what it
 * exports again. A name for several things is left out: two `export *` that
 * both have it, or a type beside a value of another declaration. */
export function exportedNames(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
): Map<string, ts.Node> {
  const names = new Map<string, ts.Node>();
  const module = checker.getSymbolAtLocation(file);
  if (!module) return names;
  for (const { name, escapedName } of checker.getExportsOfModule(module)) {
    const [target, ...others] = exportsBy(checker, module, escapedName);
    if (!target || others.length || !(target.flags & ts.SymbolFlags.Value))
      continue;
    const anchors = new Set(
      (target.declarations ?? []).map((each) => anchorOf(each)),
    );
    const [anchor] = anchors;
    if (anchors.size === 1 && anchor) names.set(name, anchor);
  }
  return names;
}

/** What a module gives by a name: its own export of it, through the names it
 * passes on, or else what each of its `export *` has. The compiler tells the
 * first of these only. */
function exportsBy(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  name: ts.__String,
): Set<ts.Symbol> {
  const found = new Set<ts.Symbol>();
  const asked = new Map<ts.Symbol, Set<ts.__String>>();
  const ask = (from: ts.Expression | undefined, name: ts.__String): void => {
    const module = from && checker.getSymbolAtLocation(from);
    if (!module || asked.get(module)?.has(name)) return;
    asked.set(module, (asked.get(module) ?? new Set()).add(name));
    visit(module, name);
  };
  const visit = (module: ts.Symbol, name: ts.__String): void => {
    const own = module.exports?.get(name);
    if (own) {
      const passed = passedOn(checker, own);
      if (passed) ask(...passed);
      else
        found.add(
          own.flags & ts.SymbolFlags.Alias
            ? checker.getAliasedSymbol(own)
            : own,
        );
    } else if (name !== ts.InternalSymbolName.Default)
      for (const star of module.exports?.get(ts.InternalSymbolName.ExportStar)
        ?.declarations ?? [])
        if (ts.isExportDeclaration(star) && !star.isTypeOnly)
          ask(star.moduleSpecifier, name);
  };
  visit(module, name);
  return found;
}

/** The module and name that an export passes on: `export { a as b } from "m"`,
 * or `import { a } from "m"; export { a };`. */
function passedOn(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
): [from: ts.Expression, name: ts.__String] | undefined {
  const declaration = symbol.declarations?.[0];
  if (!declaration || !ts.isExportSpecifier(declaration)) return undefined;
  const { moduleSpecifier } = declaration.parent.parent;
  const written = (each: ts.ImportOrExportSpecifier) =>
    ts.escapeLeadingUnderscores((each.propertyName ?? each.name).text);
  if (moduleSpecifier) return [moduleSpecifier, written(declaration)];
  const local =
    checker.getExportSpecifierLocalTargetSymbol(declaration)?.declarations?.[0];
  return local && ts.isImportSpecifier(local)
    ? [local.parent.parent.parent.moduleSpecifier, written(local)]
    : undefined;
}
