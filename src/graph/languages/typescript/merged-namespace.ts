// SPDX-License-Identifier: MIT
import ts from "typescript";
import { fromVirtual } from "./project.js";

interface FormattedSymbol {
  symbol: ts.Symbol;
  text: string;
}

/** The checker includes the actual failing symbol in this assertion. */
export function observeCompilerSymbol<T>(
  run: () => T,
): [T, FormattedSymbol | undefined] {
  const debug = (
    ts as unknown as {
      Debug?: { formatSymbol(symbol: ts.Symbol): string };
    }
  ).Debug;
  if (
    !debug ||
    typeof debug.formatSymbol !== "function" ||
    !Object.getOwnPropertyDescriptor(debug, "formatSymbol")?.writable
  )
    return [run(), undefined];
  const format = debug.formatSymbol;
  let observed: FormattedSymbol | undefined;
  // Warm-up is synchronous. Restore the formatter even if warm-up throws.
  debug.formatSymbol = (symbol) => {
    const text = format(symbol);
    observed = { symbol, text };
    return text;
  };
  try {
    return [run(), observed];
  } finally {
    debug.formatSymbol = format;
  }
}

/**
 * A property/variable symbol with a namespace as its value declaration
 * makes the compiler's type query assert. Attribute this assertion to
 * the namespace only when the symbol proves a cross-file JavaScript
 * assignment in the same common script scope.
 */
export function conflictingNamespaceFiles(
  observed: FormattedSymbol,
  message: string,
  program: ts.Program,
  captured: ReadonlySet<string>,
): string[] | undefined {
  if (
    message !==
    `Debug Failure. Unhandled declaration kind! ModuleDeclaration for ${observed.text}`
  )
    return undefined;
  const { symbol } = observed;
  const primary = symbol.valueDeclaration;
  if (
    !primary ||
    !ts.isModuleDeclaration(primary) ||
    !(symbol.flags & (ts.SymbolFlags.Variable | ts.SymbolFlags.Property))
  )
    return undefined;

  const roots = new Set(program.getRootFileNames());
  const scriptPath = (source: ts.SourceFile) => {
    if (!roots.has(source.fileName) || ts.isExternalModule(source)) return;
    const path = fromVirtual(source.fileName);
    if (path !== undefined && captured.has(path)) return path;
  };
  const namespace = primary.getSourceFile();
  const declarations = symbol.declarations ?? [];
  const hasAssignment = declarations.some((declaration) => {
    if (
      !ts.isPropertyAccessExpression(declaration) &&
      !ts.isElementAccessExpression(declaration)
    )
      return false;
    const source = declaration.getSourceFile();
    const assignment = declaration.parent;
    return (
      source !== namespace &&
      !!(source.flags & ts.NodeFlags.JavaScriptFile) &&
      !!scriptPath(source) &&
      ts.isBinaryExpression(assignment) &&
      assignment.left === declaration &&
      assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
    );
  });
  if (!hasAssignment) return undefined;
  const paths = new Set<string>();
  for (const declaration of declarations) {
    if (!ts.isModuleDeclaration(declaration)) continue;
    const path = scriptPath(declaration.getSourceFile());
    if (path === undefined) return undefined;
    paths.add(path);
  }
  return paths.size ? [...paths].sort() : undefined;
}
