// SPDX-License-Identifier: MIT
// The names under which a file can use a function with an untyped parameter,
// or an object that holds one, read from syntax: a file with none of them has
// nothing to say of such functions, and is not looked at further.
import ts from "typescript";
import { fromVirtual } from "./project.js";

/** A name that only imports, exports or declares. */
export const isImporting = (name: ts.Node): boolean =>
  ts.isImportSpecifier(name.parent) ||
  ts.isImportClause(name.parent) ||
  ts.isNamespaceImport(name.parent) ||
  ts.isImportEqualsDeclaration(name.parent) ||
  ts.isExportSpecifier(name.parent) ||
  ts.isExportAssignment(name.parent) ||
  ts.isNamespaceExport(name.parent);

const untyped = (fn: ts.SignatureDeclaration) =>
  fn.parameters.some(
    ({ type, dotDotDotToken }) =>
      !dotDotDotToken && (!type || type.kind === ts.SyntaxKind.AnyKeyword),
  );
const inner = (expression: ts.Expression | undefined) => {
  let at = expression;
  while (
    at &&
    (ts.isParenthesizedExpression(at) ||
      ts.isAsExpression(at) ||
      ts.isSatisfiesExpression(at))
  )
    at = at.expression;
  return at;
};
/** Whether a declaration is a function by name that may be asked about. */
export const isAsked = (node: ts.Node): boolean => {
  if (ts.isFunctionDeclaration(node)) return !!node.body && untyped(node);
  if (!ts.isVariableDeclaration(node) || node.type) return false;
  const value = inner(node.initializer);
  return (
    !!value &&
    (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) &&
    untyped(value)
  );
};
const nameOf = (node: ts.Node) => {
  const name = ts.getNameOfDeclaration(node as ts.Declaration);
  return name && ts.isIdentifier(name) ? name.text : undefined;
};

/** The names a module declares at its top: functions, and the names under
 * which something else goes on: an object that holds it, another export. */
interface TopNames {
  functions: string[];
  /** `default`: what the module is as a whole. */
  onward: { name: string; members: string[] }[];
}
const tops = new WeakMap<ts.SourceFile, TopNames>();
function topNames(file: ts.SourceFile): TopNames {
  const known = tops.get(file);
  if (known) return known;
  const names: TopNames = { functions: [], onward: [] };
  /** Modules imported as a whole: exported, they can hold any function. */
  const whole = new Set(
    file.statements.flatMap((statement) => {
      if (ts.isImportEqualsDeclaration(statement)) return [statement.name.text];
      const bindings =
        ts.isImportDeclaration(statement) &&
        statement.importClause?.namedBindings;
      return bindings && ts.isNamespaceImport(bindings)
        ? [bindings.name.text]
        : [];
    }),
  );
  const onward = (name: string, value: ts.Expression) => {
    const literal = inner(value);
    if (literal && ts.isIdentifier(literal))
      if (whole.has(literal.text)) names.functions.push(name);
      else names.onward.push({ name, members: [literal.text] });
    if (!literal || !ts.isObjectLiteralExpression(literal)) return;
    const members = literal.properties.flatMap((property) =>
      ts.isShorthandPropertyAssignment(property)
        ? [property.name.text]
        : ts.isPropertyAssignment(property) &&
            ts.isIdentifier(property.initializer)
          ? [property.initializer.text]
          : [],
    );
    if (members.length) names.onward.push({ name, members });
  };
  for (const statement of file.statements)
    if (ts.isVariableStatement(statement))
      for (const node of statement.declarationList.declarations) {
        if (isAsked(node)) names.functions.push(nameOf(node)!);
        else if (node.initializer) onward(nameOf(node) ?? "", node.initializer);
      }
    else if (ts.isFunctionDeclaration(statement) && isAsked(statement))
      names.functions.push(nameOf(statement) ?? "default");
    else if (ts.isExportAssignment(statement))
      onward("default", statement.expression);
    else if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamespaceExport(statement.exportClause)
    )
      names.functions.push(statement.exportClause.name.text);
    else if (
      ts.isExportDeclaration(statement) &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const { propertyName, name } of statement.exportClause.elements)
        if (whole.has((propertyName ?? name).text))
          names.functions.push(name.text);
        else if (propertyName)
          names.onward.push({ name: name.text, members: [propertyName.text] });
    } else if (
      ts.isExpressionStatement(statement) &&
      ts.isBinaryExpression(statement.expression) &&
      ts.isPropertyAccessExpression(statement.expression.left)
    ) {
      // `module.exports = …`, `exports.name = …`
      const { left, right } = statement.expression;
      const whole = left.name.text === "exports";
      onward(whole ? "default" : left.name.text, right);
    }
  tops.set(file, names);
  return names;
}

const programs = new WeakMap<ts.Program, ReadonlySet<string>>();
/** Those of every file of the checkout in a program. */
function programNames(
  program: ts.Program,
  captured: ReadonlySet<string>,
): ReadonlySet<string> {
  const known = programs.get(program);
  if (known) return known;
  // program-reader: untyped-names (scoped-readers.ts PROGRAM_READERS)
  const files = program
    .getSourceFiles()
    .filter(
      (file) =>
        !file.isDeclarationFile &&
        captured.has(fromVirtual(file.fileName) ?? ""),
    )
    .map(topNames);
  const names = new Set(files.flatMap(({ functions }) => functions));
  const onward = files.flatMap((file) => file.onward);
  for (let size = -1; size !== names.size; ) {
    size = names.size;
    for (const { name, members } of onward)
      if (members.some((member) => names.has(member))) names.add(name);
  }
  programs.set(program, names);
  return names;
}
/** The names of a program, and those of them that one file writes. */
export interface OutsideNames {
  all: ReadonlySet<string>;
  written: ReadonlySet<string>;
}
export function namesOutside(
  program: ts.Program,
  file: ts.SourceFile,
  captured: ReadonlySet<string>,
): OutsideNames {
  const all = programNames(program, captured);
  const { identifiers } = file as unknown as {
    identifiers: ReadonlyMap<string, string>;
  };
  const written = new Set<string>();
  if (all.size < identifiers.size) {
    for (const name of all) if (identifiers.has(name)) written.add(name);
  } else
    for (const name of identifiers.keys()) if (all.has(name)) written.add(name);
  return { all, written };
}

/** The names of `file` to look at: those it declares itself, those written
 * that other files have, and the local names of what it imports. */
export function untypedNames(
  file: ts.SourceFile,
  own: ReadonlySet<string>,
  outside: OutsideNames,
): ReadonlySet<string> {
  if (!outside.all.size) return own;
  const names = new Set([...own, ...outside.written]);
  // The local names of what is imported under another, or as a whole.
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) {
      // `const name = require("…")`, `const { other: name } = require("…")`
      const loads = inner(node.initializer);
      if (
        !loads ||
        !ts.isCallExpression(loads) ||
        !ts.isIdentifier(loads.expression) ||
        loads.expression.text !== "require"
      )
        return;
      if (ts.isIdentifier(node.name)) names.add(node.name.text);
      else if (ts.isObjectBindingPattern(node.name))
        for (const { propertyName, name } of node.name.elements)
          if (propertyName && ts.isIdentifier(name)) names.add(name.text);
    } else if (ts.isImportClause(node)) {
      if (node.name && outside.all.has("default")) names.add(node.name.text);
      const bindings = node.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings))
        names.add(bindings.name.text);
      else if (bindings)
        for (const { propertyName, name } of bindings.elements)
          if (propertyName && outside.all.has(propertyName.text))
            names.add(name.text);
    }
  };
  for (const statement of file.statements)
    if (ts.isImportDeclaration(statement) && statement.importClause)
      visit(statement.importClause);
    else if (ts.isImportEqualsDeclaration(statement))
      names.add(statement.name.text);
    else if (ts.isVariableStatement(statement))
      statement.declarationList.declarations.forEach(visit);
  return names;
}

/** The value a name written in an expression has in its file, by the scopes
 * around it. Undefined: none, or the scopes alone do not say. */
export function localValue(name: ts.Identifier): ts.Symbol | undefined {
  let from: ts.Node = name;
  for (let at = name.parent; at; from = at, at = at.parent) {
    // What a namespace exports is not among its locals.
    if (ts.isModuleDeclaration(at)) return undefined;
    const { locals } = at as { locals?: ReadonlyMap<ts.__String, ts.Symbol> };
    const symbol = locals?.get(name.escapedText);
    if (
      !symbol ||
      !(symbol.flags & (ts.SymbolFlags.Value | ts.SymbolFlags.Alias))
    )
      continue;
    // A parameter's default does not see what the body declares.
    return ts.isParameter(from) && !symbol.declarations?.every(ts.isParameter)
      ? undefined
      : symbol;
  }
  return undefined;
}
