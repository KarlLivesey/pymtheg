// SPDX-License-Identifier: MIT
// What a file can use of other modules' functions with an untyped parameter:
// the names of its own that stand for one, for an object that holds some or
// for a module as a whole, found by what each import binds and never by how
// a function is called where it is declared.
import ts from "typescript";
import type { Extraction } from "./extract-context.js";
import type { Thing, WholeModules } from "./handed-modules.js";

/** The names of the file to look at. */
export function importedNames(
  ex: Extraction,
  modules: WholeModules,
): ReadonlySet<string> {
  const { checker, file } = ex;
  const names = new Set<string>();

  function watch(name: string, thing: Thing | undefined): void {
    if (!thing) return;
    if ("place" in thing) return void names.add(name);
    const held = modules.namesIn(thing.module);
    if (!held.size) return;
    names.add(name);
    for (const one of held) names.add(one);
  }
  const bound = (name: ts.Identifier | undefined) =>
    name &&
    watch(name.text, modules.thingOf(checker.getSymbolAtLocation(name)));

  function declaration({ importClause }: ts.ImportDeclaration): void {
    if (!importClause || importClause.isTypeOnly) return;
    const { name, namedBindings } = importClause;
    bound(name);
    if (!namedBindings) return;
    if (ts.isNamespaceImport(namedBindings)) bound(namedBindings.name);
    else
      for (const { isTypeOnly, name } of namedBindings.elements)
        if (!isTypeOnly) bound(name);
  }
  /** `import("…")` and `require("…")`: the names it binds, and those the
   * module is read by. */
  function loaded(load: ts.CallExpression): void {
    const module = checker.getSymbolAtLocation(load.arguments[0]!);
    const thing = modules.thingOf(module);
    if (thing && "module" in thing)
      for (const name of modules.namesIn(thing.module)) names.add(name);
    const holder = ts.isPropertyAccessExpression(load.parent)
      ? load.parent.parent
      : load.parent;
    if (!ts.isVariableDeclaration(holder)) return;
    if (ts.isIdentifier(holder.name)) bound(holder.name);
    else if (ts.isObjectBindingPattern(holder.name))
      for (const { name } of holder.name.elements)
        if (ts.isIdentifier(name)) bound(name);
  }
  const visit = (statements: readonly ts.Statement[]): void => {
    for (const statement of statements)
      if (ts.isImportDeclaration(statement)) declaration(statement);
      else if (ts.isImportEqualsDeclaration(statement)) {
        if (!statement.isTypeOnly) bound(statement.name);
      } else if (ts.isModuleDeclaration(statement)) {
        let { body } = statement;
        while (body && ts.isModuleDeclaration(body)) body = body.body;
        if (body && ts.isModuleBlock(body)) visit(body.statements);
      }
  };
  visit(file.statements);
  for (const load of ex.loads) loaded(load);
  return names;
}
