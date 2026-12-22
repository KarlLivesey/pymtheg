// SPDX-License-Identifier: MIT
// Which names bind a file that failed to parse: through an import, a
// re-export, `import =`, `require`, `import()`, or a global the file declares.
import ts from "typescript";
import { aliasChain } from "./alias-chain.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { fromVirtual, toVirtual } from "./project.js";
import { bindingSpecifier } from "./symbols.js";

/** What one program knows of its failed files. */
export interface FailedFiles {
  readonly checker: ts.TypeChecker;
  readonly program: ts.Program;
  readonly captured: ReadonlySet<string>;
  readonly resolveModule: (
    specifier: ts.StringLiteralLike,
  ) => string | undefined;
  readonly invalid: (path: string) => boolean;
  /** Global names the failed files declare, with those files. */
  readonly names: ReadonlyMap<string, readonly string[]>;
  /** Each symbol's own failed files, once asked. */
  readonly bound: Map<ts.Symbol, readonly string[]>;
}

const NONE: readonly string[] = [];

/** The failed module itself, or the failed modules of its `export *` closure. */
function failedIn(
  files: FailedFiles,
  module: string,
  seen = new Set<string>(),
): string[] {
  if (seen.has(module)) return [];
  seen.add(module);
  if (files.invalid(module)) return [module];
  const source = files.program.getSourceFile(toVirtual(module));
  return (source?.statements ?? []).flatMap((statement) => {
    if (
      !ts.isExportDeclaration(statement) ||
      statement.exportClause ||
      !statement.moduleSpecifier ||
      !ts.isStringLiteralLike(statement.moduleSpecifier)
    )
      return [];
    const next = files.resolveModule(statement.moduleSpecifier);
    return next === undefined ? [] : failedIn(files, next, seen);
  });
}

/**
 * The failed files a module specifier names. A name found elsewhere
 * (`resolved`) does not come from an `export *` of a failed file.
 */
export function failedModules(
  files: FailedFiles,
  specifier: ts.Node | undefined,
  resolved = false,
): readonly string[] {
  if (!specifier || !ts.isStringLiteralLike(specifier)) return NONE;
  const module = files.resolveModule(specifier);
  if (module === undefined) return NONE;
  if (files.invalid(module)) return [module];
  return resolved ? NONE : failedIn(files, module);
}

/** The specifier of `require("…")` or `import("…")`, also awaited. */
export function loadedSpecifier(value: ts.Node | undefined) {
  while (
    value &&
    (ts.isAwaitExpression(value) || ts.isParenthesizedExpression(value))
  )
    value = value.expression;
  return value &&
    ts.isCallExpression(value) &&
    ((ts.isIdentifier(value.expression) &&
      value.expression.text === "require") ||
      isDynamicImportCallee(value.expression))
    ? value.arguments[0]
    : undefined;
}

function boundDirectly(files: FailedFiles, symbol: ts.Symbol) {
  const declaration = symbol.declarations?.[0];
  const path = declaration && fromVirtual(declaration.getSourceFile().fileName);
  if (path === undefined || !files.captured.has(path)) return NONE;
  if (symbol.flags & ts.SymbolFlags.Alias)
    return failedModules(
      files,
      bindingSpecifier(symbol),
      !!files.checker.getAliasedSymbol(symbol).declarations?.length,
    );
  return failedModules(
    files,
    loadedSpecifier(
      ts.isVariableDeclaration(declaration!)
        ? declaration.initializer
        : ts.isBinaryExpression(declaration!)
          ? declaration.right
          : undefined,
    ),
  );
}

/** The failed files a symbol binds, through its aliases and `export =`. */
export function failedBinding(
  files: FailedFiles,
  symbol: ts.Symbol,
): readonly string[] {
  return aliasChain(files.checker, symbol).flatMap((step) => {
    let found = files.bound.get(step);
    if (!found)
      files.bound.set(step, (found = boundDirectly(files, step)));
    return found;
  });
}

/** Whether a declaration is a value at the top level of a script: a global. */
function isScriptGlobal(node: ts.Declaration): boolean {
  const statement = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  const source = statement.parent as ts.SourceFile & {
    externalModuleIndicator?: unknown;
    commonJsModuleIndicator?: unknown;
  };
  return (
    !ts.isInterfaceDeclaration(node) &&
    !ts.isTypeAliasDeclaration(node) &&
    ts.isSourceFile(source) &&
    !source.externalModuleIndicator &&
    !source.commonJsModuleIndicator
  );
}

/**
 * The failed files that declare the global `name` stands for: one nothing
 * else declares (`undefined`, or the compiler's unknown symbol), or a script
 * value the failed file merges into or duplicates.
 */
export function failedGlobal(
  files: FailedFiles,
  name: ts.Identifier,
  symbol: ts.Symbol | undefined,
): readonly string[] {
  const declared = files.names.get(name.text);
  if (!declared || (symbol && symbol.flags & ts.SymbolFlags.Alias)) return NONE;
  return !symbol?.declarations?.length || symbol.declarations.some(isScriptGlobal)
    ? declared
    : NONE;
}
