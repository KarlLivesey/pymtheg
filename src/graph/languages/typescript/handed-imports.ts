// SPDX-License-Identifier: MIT
// What a file can use of other modules' functions with an untyped parameter:
// the names of its own that stand for one, for an object that holds some or
// for a module as a whole, found by what each import binds and never by how
// a function is called where it is declared. An import that leads to no
// module the checker reads is a lead: it can still be one of the checkout's,
// where the program runs (handed-leads.ts).
import ts from "typescript";
import type { Extraction } from "./extract-context.js";
import type { Lead } from "./handed-leads.js";
import type { Thing, WholeModules } from "./handed-modules.js";
import { identifiersNamed } from "./identifier-index.js";
import { fromVirtual } from "./project.js";
import { restoreNames } from "./rename.js";

export interface Imported {
  /** Names of the file to look at. */
  names: Set<string>;
  leads: Lead[];
}

/** Whether a text is handed to a call that can load the module it is a path
 * to, and give it here: by what the call gives, or to a function handed over
 * beside it. */
export function isPathArgument(node: ts.Node): node is ts.StringLiteralLike {
  if (!ts.isStringLiteralLike(node) || !/^\.{1,2}(?:\/|$)/.test(node.text))
    return false;
  const call = node.parent;
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return false;
  if (call.expression === node) return false;
  const statement = ts.isAwaitExpression(call.parent)
    ? call.parent.parent
    : call.parent;
  return (
    !ts.isExpressionStatement(statement) ||
    !!call.arguments?.some(
      (one) => ts.isFunctionLike(one) && one.parameters.length > 0,
    )
  );
}

export function importedNames(ex: Extraction, modules: WholeModules): Imported {
  const { checker, file, importer } = ex;
  const names = new Set<string>();
  const leads: Lead[] = [];

  /** Whether an import leads out of the checkout, whatever runs it. */
  function isOutside(specifier: ts.StringLiteralLike): boolean {
    const written = specifier.text;
    if (/^[a-z][a-z\d+.-]*:/i.test(written) || importer.declares(written))
      return true;
    const { path } = ex.specifierResolution(specifier);
    return path !== undefined && /(?:^|\/)node_modules\//.test(path);
  }
  function lead(
    specifier: ts.StringLiteralLike,
    taken: readonly string[],
    whole: boolean,
  ): void {
    if ((whole || taken.length) && !isOutside(specifier))
      leads.push([
        specifier.text,
        [...new Set(taken)].map((name) => restoreNames(name, ex.context.fresh)),
        whole,
      ]);
  }
  /** What the file takes of a module it has under a name. */
  function takenBy(name: ts.Identifier): { taken: string[]; whole: boolean } {
    const taken: string[] = [];
    let whole = false;
    for (const use of identifiersNamed(file, [name.text])) {
      if (use === name) continue;
      const { parent } = use;
      if (ts.isPropertyAccessExpression(parent) && parent.expression === use)
        taken.push(parent.name.text);
      else if (ts.isPropertyAccessExpression(parent)) continue;
      else whole = true;
    }
    return { taken, whole };
  }
  /** A name an import binds. `as`: what it takes of the module by name
   * (`default` too), undefined for the module as a whole. */
  function bound(
    name: ts.Identifier,
    as: string | undefined,
    specifier: ts.StringLiteralLike | undefined,
  ): void {
    const symbol = checker.getSymbolAtLocation(name);
    const target = symbol && modules.behind(symbol);
    if (target && !isDeclaredOnly(target)) {
      watch(name.text, modules.thingOf(target));
      return;
    }
    if (!specifier) return;
    if (as !== undefined && as !== "default")
      return lead(specifier, [as], false);
    const { taken, whole } = takenBy(name);
    // Read by its members alone, it is the object, or CommonJS module, that
    // has them.
    if (as === "default")
      lead(specifier, whole ? ["default", ...taken] : taken, false);
    else lead(specifier, taken, whole);
  }
  /** Whether only a declaration file of the checkout has it: the module
   * beside that file is what runs. */
  function isDeclaredOnly({ declarations }: ts.Symbol): boolean {
    return !!declarations?.every((declaration) => {
      const source = declaration.getSourceFile();
      const path = fromVirtual(source.fileName);
      return (
        source.isDeclarationFile &&
        path !== undefined &&
        !/(?:^|\/)node_modules\//.test(path) &&
        ex.inCheckout(declaration)
      );
    });
  }
  function watch(name: string, thing: Thing | undefined): void {
    if (!thing) return;
    if ("place" in thing) return void names.add(name);
    const held = modules.namesIn(thing.module);
    if (!held.size) return;
    names.add(name);
    for (const one of held) names.add(one);
  }

  function declaration({
    importClause,
    moduleSpecifier,
  }: ts.ImportDeclaration) {
    if (!importClause || importClause.isTypeOnly) return;
    const from = moduleSpecifier as ts.StringLiteralLike;
    const { name, namedBindings } = importClause;
    if (name) bound(name, "default", from);
    if (!namedBindings) return;
    if (ts.isNamespaceImport(namedBindings))
      bound(namedBindings.name, undefined, from);
    else
      for (const { isTypeOnly, propertyName, name } of namedBindings.elements)
        if (!isTypeOnly) bound(name, (propertyName ?? name).text, from);
  }
  function reExport(node: ts.ExportDeclaration): void {
    const { exportClause, isTypeOnly, moduleSpecifier } = node;
    if (!moduleSpecifier || isTypeOnly) return;
    const from = moduleSpecifier as ts.StringLiteralLike;
    // What is found is among the exports of this module.
    const module = checker.getSymbolAtLocation(from);
    if (module && !isDeclaredOnly(module)) return;
    if (exportClause && ts.isNamedExports(exportClause))
      lead(
        from,
        exportClause.elements.map(
          ({ propertyName, name }) => (propertyName ?? name).text,
        ),
        false,
      );
    else lead(from, [], true);
  }
  /** `import("…")` and `require("…")`: where it binds names the compiler
   * knows as imports, those; else what is done with the module there. */
  function loaded(load: ts.CallExpression): void {
    const from = load.arguments[0]!;
    if (!ts.isStringLiteralLike(from)) return;
    const holder = load.parent;
    const bindings =
      ts.isVariableDeclaration(holder) && holder.initializer === load
        ? ts.isIdentifier(holder.name)
          ? [holder.name]
          : ts.isObjectBindingPattern(holder.name)
            ? holder.name.elements.flatMap(({ name }) =>
                ts.isIdentifier(name) ? [name] : [],
              )
            : []
        : [];
    const module = checker.getSymbolAtLocation(from);
    if (module && !isDeclaredOnly(module)) {
      watch("", { module });
      for (const name of bindings) bound(name, undefined, undefined);
      if (
        ts.isPropertyAccessExpression(holder) &&
        ts.isVariableDeclaration(holder.parent) &&
        ts.isIdentifier(holder.parent.name)
      )
        bound(holder.parent.name, undefined, undefined);
      return;
    }
    const taken = modules.takenFrom(load);
    const [only] = bindings;
    if (taken) lead(from, taken, false);
    else if (only && ts.isVariableDeclaration(holder) && holder.name === only) {
      const { taken, whole } = takenBy(only);
      lead(from, ["default", ...taken], whole);
    } else lead(from, ["default"], true);
  }

  const visit = (statements: readonly ts.Statement[]): void => {
    for (const statement of statements)
      if (ts.isImportDeclaration(statement)) declaration(statement);
      else if (ts.isExportDeclaration(statement)) reExport(statement);
      else if (ts.isImportEqualsDeclaration(statement)) {
        const { isTypeOnly, moduleReference, name } = statement;
        if (isTypeOnly) continue;
        const from =
          ts.isExternalModuleReference(moduleReference) &&
          ts.isStringLiteralLike(moduleReference.expression)
            ? moduleReference.expression
            : undefined;
        bound(name, undefined, from);
      } else if (ts.isModuleDeclaration(statement)) {
        let { body } = statement;
        while (body && ts.isModuleDeclaration(body)) body = body.body;
        if (body && ts.isModuleBlock(body)) visit(body.statements);
      }
  };
  visit(file.statements);
  for (const load of ex.loads) loaded(load);
  // `jest.requireActual("./run.js")`, `createRequire(…)("./run.js")`: whoever
  // is given a path to a module can load it.
  const loads = new Set<ts.Node>(ex.loads);
  for (const path of ex.pathArguments)
    if (!loads.has(path.parent)) lead(path, [], true);
  names.delete("");
  return { names, leads };
}
