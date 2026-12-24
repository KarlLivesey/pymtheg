// SPDX-License-Identifier: MIT
/**
 * The plain values of a JavaScript config, read from its text: constants of
 * the file and of files it imports, objects as they are put together, and
 * paths by Node's own functions. Nothing is run; what is computed has no value.
 */
import { posix } from "node:path";
import ts from "typescript";

/** `path.join` for a function that the file has from Node's own module. */
function nodeFunction(callee: ts.Expression): string | undefined {
  const owner = ts.isPropertyAccessExpression(callee)
    ? callee.expression
    : callee;
  if (!ts.isIdentifier(owner)) return undefined;
  for (const statement of callee.getSourceFile().statements) {
    let from: string | undefined;
    let names: readonly (ts.Node & { name?: ts.Node })[] = [];
    if (ts.isImportDeclaration(statement)) {
      from = (statement.moduleSpecifier as ts.StringLiteral).text;
      const { name, namedBindings } = statement.importClause ?? {};
      names = [
        ...(name ? [name] : []),
        ...(namedBindings
          ? ts.isNamespaceImport(namedBindings)
            ? [namedBindings.name]
            : namedBindings.elements
          : []),
      ];
    } else if (ts.isVariableStatement(statement))
      for (const { name, initializer } of statement.declarationList
        .declarations)
        if (
          initializer &&
          ts.isCallExpression(initializer) &&
          initializer.expression.getText() === "require" &&
          initializer.arguments[0] &&
          ts.isStringLiteralLike(initializer.arguments[0])
        ) {
          from = initializer.arguments[0].text;
          names = ts.isObjectBindingPattern(name) ? name.elements : [name];
        }
    const module = /^(?:node:)?(path|url)$/.exec(from ?? "")?.[1];
    if (!module) continue;
    for (const each of names) {
      const own = (each.name ?? each) as ts.Identifier;
      if (own.text !== owner.text) continue;
      const original = (each as ts.ImportSpecifier | ts.BindingElement)
        .propertyName;
      return `${module}.${
        ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : original
            ? original.getText()
            : own.text
      }`;
    }
  }
  return undefined;
}

export function configValues(
  has: (path: string) => boolean,
  textOf: (path: string) => string,
) {
  const trees = new Map<string, ts.SourceFile>();
  function treeOf(file: string) {
    let tree = trees.get(file);
    if (!tree)
      trees.set(
        file,
        (tree = ts.createSourceFile(
          file,
          textOf(file),
          ts.ScriptTarget.Latest,
          true,
        )),
      );
    return tree;
  }

  /** A `const` of a file. An object given to a function (`define({ … })`)
   * stands for what the function gives. */
  function constantOf(file: ts.SourceFile, name: string) {
    for (const statement of file.statements)
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & ts.NodeFlags.Const
      )
        for (const { name: own, initializer } of statement.declarationList
          .declarations)
          if (ts.isIdentifier(own) && own.text === name && initializer) {
            const [only, ...others] = ts.isCallExpression(initializer)
              ? initializer.arguments
              : [];
            return only && !others.length && ts.isObjectLiteralExpression(only)
              ? only
              : initializer;
          }
    return undefined;
  }
  /** What a name stands for: a constant of its file, or of one it imports. */
  function valueOf(name: ts.Identifier): ts.Expression | undefined {
    const file = name.getSourceFile();
    const own = constantOf(file, name.text);
    if (own) return own;
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      const from = (statement.moduleSpecifier as ts.StringLiteral).text;
      const path = posix.join(posix.dirname(file.fileName), from);
      if (!bindings || !ts.isNamedImports(bindings) || !has(path)) continue;
      for (const { name: local, propertyName } of bindings.elements)
        if (local.text === name.text)
          return constantOf(treeOf(path), (propertyName ?? local).text);
    }
    return undefined;
  }

  /** A path in plain values. */
  function pathOf(node: ts.Expression, depth = 0): string | undefined {
    if (depth > 20) return undefined;
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) {
      if (node.text === "__dirname")
        return posix.dirname(node.getSourceFile().fileName);
      const value = valueOf(node);
      return value && pathOf(value, depth + 1);
    }
    if (ts.isPropertyAccessExpression(node))
      return node.getText() === "import.meta.dirname"
        ? posix.dirname(node.getSourceFile().fileName)
        : undefined;
    if (!ts.isCallExpression(node)) return undefined;
    const name = nodeFunction(node.expression);
    const [first] = node.arguments;
    if (!first) return undefined;
    if (name === "url.fileURLToPath")
      return first.getText() === "import.meta.url"
        ? node.getSourceFile().fileName
        : undefined;
    if (name === "path.dirname") {
      const path = pathOf(first, depth + 1);
      return path && posix.dirname(path);
    }
    if (name !== "path.resolve" && name !== "path.join") return undefined;
    const parts = node.arguments.map((part) => pathOf(part, depth + 1));
    return parts.every((part) => part !== undefined)
      ? name === "path.resolve"
        ? parts.reduce((path, part) => posix.resolve(path, part), "/")
        : posix.join(...parts)
      : undefined;
  }

  /** An object's properties, a later one in place of an earlier; undefined
   * where it takes in what has no value here. Methods are left out. */
  function propertiesOf(
    object: ts.ObjectLiteralExpression,
    depth = 0,
  ): Map<string, ts.Expression> | undefined {
    const found = new Map<string, ts.Expression>();
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        const value = ts.isIdentifier(property.expression)
          ? valueOf(property.expression)
          : property.expression;
        const inner =
          value && ts.isObjectLiteralExpression(value) && depth < 20
            ? propertiesOf(value, depth + 1)
            : undefined;
        if (!inner) return undefined;
        for (const [key, each] of inner) found.set(key, each);
        continue;
      }
      const { name } = property;
      if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name))
        return undefined;
      if (ts.isPropertyAssignment(property))
        found.set(name.text, property.initializer);
      else if (ts.isShorthandPropertyAssignment(property))
        found.set(name.text, property.name);
      else found.delete(name.text);
    }
    return found;
  }

  /** The objects that a config gives: the outermost ones of its export. */
  function objectsOf(config: string) {
    const found: ts.ObjectLiteralExpression[] = [];
    const seen = new Set<ts.Node>();
    const visit = (node: ts.Node) => {
      if (seen.has(node)) return;
      seen.add(node);
      const value = ts.isIdentifier(node) ? valueOf(node) : undefined;
      if (value) visit(value);
      else if (ts.isObjectLiteralExpression(node)) found.push(node);
      else ts.forEachChild(node, visit);
    };
    for (const statement of treeOf(config).statements)
      if (ts.isExportAssignment(statement)) visit(statement.expression);
      else if (
        ts.isExpressionStatement(statement) &&
        ts.isBinaryExpression(statement.expression) &&
        statement.expression.left.getText() === "module.exports"
      )
        visit(statement.expression.right);
    return found;
  }
  return { valueOf, pathOf, propertiesOf, objectsOf };
}
