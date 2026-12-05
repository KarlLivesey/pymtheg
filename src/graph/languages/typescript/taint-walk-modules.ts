// SPDX-License-Identifier: MIT
import ts from "typescript";
import { isDynamicImportCallee } from "./import-syntax.js";
import { fromVirtual, toVirtual } from "./project.js";
import { bindingSpecifier } from "./symbols.js";
import {
  BUDGET_REACHED,
  STACK_LIMIT,
  unanswered,
  type TaintInput,
} from "./taint-state.js";

/** The failed modules a module specifier or binding reaches, read in its
 * own source file and mode. */
export function moduleCauseReader({
  program,
  checker,
  captured,
  resolveModule,
  invalid,
}: TaintInput) {
  /** The failed module itself, or the failed modules of its `export *` closure. */
  const failedIn = (module: string, seen: Set<string>): string[] => {
    if (seen.has(module)) return [];
    seen.add(module);
    if (invalid(module)) return [module];
    const source = program.getSourceFile(toVirtual(module));
    if (!source) return [];
    const found: string[] = [];
    for (const statement of source.statements)
      if (
        ts.isExportDeclaration(statement) &&
        !statement.exportClause &&
        statement.moduleSpecifier &&
        ts.isStringLiteralLike(statement.moduleSpecifier)
      ) {
        const next = resolveModule(statement.moduleSpecifier);
        if (next !== undefined) found.push(...failedIn(next, seen));
      }
    return found;
  };
  /** Causes of a module specifier in its own source file and mode. */
  const moduleCauses = (
    specifier: ts.Expression | undefined,
    resolved: boolean,
  ): string[] => {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return [];
    const module = resolveModule(specifier);
    if (module === undefined) return [];
    if (invalid(module)) return [module];
    // Through `export *`: only when the name was not found elsewhere.
    return resolved ? [] : failedIn(module, new Set());
  };
  const resolvedAlias = (symbol: ts.Symbol): boolean => {
    try {
      return !!checker.getAliasedSymbol(symbol).declarations?.length;
    } catch (error) {
      return unanswered(error);
    }
  };
  /** Whether a binding resolves directly into a failed file, for one symbol. */
  const direct = (symbol: ts.Symbol): string[] => {
    const declaration = symbol.declarations?.[0];
    const path =
      declaration && fromVirtual(declaration.getSourceFile().fileName);
    if (!declaration || path === undefined || !captured.has(path)) return [];
    try {
      if (symbol.flags & ts.SymbolFlags.Alias)
        return moduleCauses(bindingSpecifier(symbol), resolvedAlias(symbol));
      // `const b = require("./bad")`, `module.exports = require("./bad")`,
      // `const m = await import("./bad")`.
      let value: ts.Expression | undefined = ts.isVariableDeclaration(
        declaration,
      )
        ? declaration.initializer
        : ts.isBinaryExpression(declaration)
          ? declaration.right
          : undefined;
      while (
        value &&
        (ts.isAwaitExpression(value) || ts.isParenthesizedExpression(value))
      )
        value = value.expression;
      if (
        value &&
        ts.isCallExpression(value) &&
        ((ts.isIdentifier(value.expression) &&
          value.expression.text === "require") ||
          isDynamicImportCallee(value.expression)) &&
        value.arguments.length >= 1
      )
        return moduleCauses(value.arguments[0], false);
      return [];
    } catch (error) {
      // A stack limit here: not known to bind a failed file, so the link
      // is reported `taint-budget-exhausted` like the rest.
      if (error === BUDGET_REACHED || error === STACK_LIMIT) return [];
      throw error;
    }
  };
  return { moduleCauses, resolvedAlias, direct };
}
