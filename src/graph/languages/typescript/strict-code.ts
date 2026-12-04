// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * JavaScript strictness and Annex B block functions, read from syntax alone.
 *
 * The compiler's own binder decides strictness from compiler options (a
 * `.cjs` file is a module to it, and `alwaysStrict` makes every file strict),
 * but the code runs with the strictness its source declares. Callers that must
 * not over-claim a binding use these rules instead.
 */

export const isFunctionScope = (
  node: ts.Node,
): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(node) && !!(node as ts.FunctionLikeDeclaration).body;

/** ES module by extension, or by import/export syntax outside `.cjs`/`.cts`. */
export function esmSyntax(path: string, file: ts.SourceFile): boolean {
  if (/\.m[jt]s$/.test(path)) return true;
  if (/\.c[jt]s$/.test(path)) return false;
  return file.statements.some(
    (statement) =>
      ts.isImportDeclaration(statement) ||
      ts.isExportDeclaration(statement) ||
      ts.isExportAssignment(statement) ||
      (ts.canHaveModifiers(statement) &&
        !!ts
          .getModifiers(statement)
          ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)),
  );
}

/** Whether a directive prologue contains `"use strict"` (spelled without escapes). */
function useStrict(file: ts.SourceFile, statements: readonly ts.Statement[]) {
  for (const statement of statements) {
    if (
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression)
    )
      return false;
    if (statement.expression.getText(file).slice(1, -1) === "use strict")
      return true;
  }
  return false;
}

/** A memoised test of whether code at a node is strict-mode code. */
export function strictness(
  file: ts.SourceFile,
  esm: boolean,
): (node: ts.Node) => boolean {
  const memo = new Map<ts.Node, boolean>();
  const isStrict = (node: ts.Node): boolean => {
    if (esm) return true;
    const known = memo.get(node);
    if (known !== undefined) return known;
    let result: boolean;
    if (ts.isSourceFile(node)) result = useStrict(file, node.statements);
    else if (ts.isClassLike(node)) result = true;
    else if (
      isFunctionScope(node) &&
      node.body &&
      ts.isBlock(node.body) &&
      useStrict(file, node.body.statements)
    )
      result = true;
    else result = isStrict(node.parent);
    memo.set(node, result);
    return result;
  };
  return isStrict;
}

/**
 * Annex B.3.3: a plain function declaration directly in a block or case
 * clause (or, B.3.4, as an `if` branch) that in sloppy code may also assign
 * a `var` of its name in the enclosing function or script. Returns the
 * statement list's holder, or undefined when the declaration is not one.
 * Whether a lexical declaration of the same name prevents the `var` is left
 * to the caller.
 */
export function annexBHolder(
  node: ts.FunctionDeclaration,
): ts.Node | undefined {
  if (
    !node.name ||
    !node.body ||
    node.asteriskToken ||
    ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
  )
    return undefined;
  let holder: ts.Node = node.parent;
  while (ts.isLabeledStatement(holder)) holder = holder.parent;
  if (ts.isBlock(holder))
    return isFunctionScope(holder.parent) ||
      ts.isClassStaticBlockDeclaration(holder.parent)
      ? undefined
      : holder;
  return ts.isCaseClause(holder) ||
    ts.isDefaultClause(holder) ||
    (ts.isIfStatement(holder) &&
      (holder.thenStatement === node || holder.elseStatement === node))
    ? holder
    : undefined;
}
