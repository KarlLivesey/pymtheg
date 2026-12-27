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

/** What a module gives by a name: its own export of it, or else what each of
 * its `export *` has. The compiler tells the first of these only. */
function exportsBy(
  checker: ts.TypeChecker,
  module: ts.Symbol,
  name: ts.__String,
): Set<ts.Symbol> {
  const found = new Set<ts.Symbol>();
  const pending = new Set([module]);
  for (const each of pending) {
    const own = each.exports?.get(name);
    if (own)
      found.add(
        own.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(own) : own,
      );
    else if (name !== ts.InternalSymbolName.Default)
      for (const star of each.exports?.get(ts.InternalSymbolName.ExportStar)
        ?.declarations ?? []) {
        const from = ts.isExportDeclaration(star) && star.moduleSpecifier;
        const next = from && checker.getSymbolAtLocation(from);
        if (next) pending.add(next);
      }
  }
  return found;
}
