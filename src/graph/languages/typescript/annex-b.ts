// SPDX-License-Identifier: MIT
import ts from "typescript";
import { esmSyntax, isFunctionScope, strictness } from "./strict-code.js";

/**
 * Annex B.3.3: in sloppy code, evaluating a block-level function declaration
 * also assigns it to the same-named `var` of the enclosing function or
 * script, creating that `var` when the scope has none. A bare-name use of
 * the name anywhere in that scope can then reach the block declaration.
 *
 * The compiler binds the declaration to its block whenever it reads the file
 * as strict (every `.cjs` file, `alwaysStrict`), so it answers the outer
 * binding alone. This records, per binding the compiler would answer, the
 * sloppy scopes where a block declaration may replace it. A binding the
 * compiler already merged with the block declaration is a candidate set and
 * is left alone.
 */
export function annexBBindings(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  /** Declarations for which annexBHolder (strict-code.ts) holds. */
  blockFunctions: readonly ts.FunctionDeclaration[],
) {
  let replaced: Map<ts.Symbol, ts.Node[]> | undefined;

  function scopes() {
    if (replaced) return replaced;
    replaced = new Map();
    if (!blockFunctions.length) return replaced;
    const isStrict = strictness(
      file,
      esmSyntax(file.fileName, file) ||
        file.impliedNodeFormat === ts.ModuleKind.ESNext,
    );
    for (const node of blockFunctions) {
      if (isStrict(node.parent)) continue;
      let scope: ts.Node = node.parent;
      while (!isFunctionScope(scope) && !ts.isSourceFile(scope))
        scope = scope.parent;
      const binding = checker.resolveName(
        node.name!.text,
        ts.isSourceFile(scope) ? scope : scope.body!,
        ts.SymbolFlags.Alias | ts.SymbolFlags.Value,
        false,
      );
      if (!binding || binding.declarations?.includes(node)) continue;
      const bindings =
        binding.flags & ts.SymbolFlags.Alias
          ? [binding, checker.getAliasedSymbol(binding)]
          : [binding];
      for (const symbol of bindings) {
        const list = replaced.get(symbol);
        if (list) list.push(scope);
        else replaced.set(symbol, [scope]);
      }
    }
    return replaced;
  }

  return {
    /** A block declaration may replace this binding somewhere in the file. */
    replaced: (symbol: ts.Symbol) => scopes().has(symbol),
    /** ...in a scope containing this use (any scope, without a use). */
    replacedAt: (symbol: ts.Symbol, use: ts.Node | undefined) =>
      !!scopes()
        .get(symbol)
        ?.some(
          (scope) => !use || (use.pos >= scope.pos && use.end <= scope.end),
        ),
  };
}
