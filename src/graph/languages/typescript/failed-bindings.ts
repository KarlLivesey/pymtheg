// SPDX-License-Identifier: MIT
// Which names bind a file that failed to parse: through an import, a
// re-export, `import =`, `require`, `import()`, or a global the file declares.
import ts from "typescript";
import { aliasChain } from "./alias-chain.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { dependentFiles } from "./analysis-workspace.js";
import { fromVirtual, toVirtual } from "./project.js";
import type { Merge } from "./project-syntax.js";
import { bindingSpecifier } from "./symbols.js";

/** A declaration of a failed file that merges into another file's. */
export type FailedMerge = Merge & { file: string };

/** What one program knows of its failed files. */
export interface FailedFiles {
  readonly checker: ts.TypeChecker;
  readonly program: ts.Program;
  readonly captured: ReadonlySet<string>;
  readonly resolveModule: (
    specifier: ts.StringLiteralLike,
  ) => string | undefined;
  readonly invalid: (path: string) => boolean;
  /** The files this program would include and could not read. */
  readonly unread: ReadonlySet<string>;
  /** Global names the failed files declare, with those files. */
  readonly names: ReadonlyMap<string, readonly string[]>;
  /** By name, what the failed files merge into other files' declarations. */
  readonly merges: ReadonlyMap<string, readonly FailedMerge[]>;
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
    if (!found) files.bound.set(step, (found = boundDirectly(files, step)));
    return found;
  });
}

/** Declared in a script, or in a `declare global` block. */
export function isGlobal(node: ts.Node): boolean {
  const source = node.getSourceFile() as ts.SourceFile & {
    externalModuleIndicator?: unknown;
    commonJsModuleIndicator?: unknown;
  };
  return (
    (!source.externalModuleIndicator && !source.commonJsModuleIndicator) ||
    !!ts.findAncestor(
      node,
      (at) => (at.flags & ts.NodeFlags.GlobalAugmentation) !== 0,
    )
  );
}

/** Whether a declaration is a value at the top level of the global scope. */
function isGlobalValue(node: ts.Declaration): boolean {
  const statement = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  return (
    !ts.isInterfaceDeclaration(node) &&
    !ts.isTypeAliasDeclaration(node) &&
    (ts.isSourceFile(statement.parent) || ts.isModuleBlock(statement.parent)) &&
    isGlobal(node)
  );
}

/** The declarations failed files merge into a class, interface or namespace. */
export const failedMerges = (
  files: FailedFiles,
  symbol: ts.Symbol,
): readonly FailedMerge[] =>
  (files.merges.get(symbol.name) ?? []).filter(
    ({ global }) => !global || symbol.declarations?.some(isGlobal),
  );

/**
 * The program's files whose types can rest on a failed file: those that
 * import one, directly or through other files. Undefined for every file,
 * when a failed file, or one that imports it, declares beyond itself.
 */
export function filesReaching(
  files: FailedFiles,
): ReadonlySet<string> | undefined {
  if (files.names.size || files.merges.size) return undefined;
  const seeds = new Set<string>();
  // program-reader: failed-files (scoped-readers.ts PROGRAM_READERS)
  for (const source of files.program.getSourceFiles()) {
    const { imports = [] } = source as ts.SourceFile & {
      imports?: readonly ts.StringLiteralLike[];
    };
    if (
      imports.some(
        (specifier) =>
          !files.checker.getSymbolAtLocation(specifier)?.declarations?.length &&
          failedModules(files, specifier, true).length,
      )
    )
      seeds.add(source.fileName);
  }
  return dependentFiles(files.program, seeds, false);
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
  return !symbol?.declarations?.length ||
    symbol.declarations.some(isGlobalValue)
    ? declared
    : NONE;
}
