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

  /** A `const` of a file that is only read there. An object that is all a
   * function is given (`define({ … })`) stands for what the function gives. */
  function constantOf(file: ts.SourceFile, name: string) {
    for (const statement of file.statements)
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & ts.NodeFlags.Const
      )
        for (const { name: own, initializer } of statement.declarationList
          .declarations)
          if (ts.isIdentifier(own) && own.text === name && initializer) {
            const value = plain(initializer);
            const [only, ...others] = ts.isCallExpression(value)
              ? value.arguments
              : [];
            return readOnly(
              file,
              name,
              only && !others.length && ts.isObjectLiteralExpression(only)
                ? only
                : value,
            );
          }
    return undefined;
  }
  /** What a name stands for: a constant of its file, or of one it imports. */
  function valueOf(name: ts.Identifier): ts.Expression | undefined {
    if (declaredWithin(name)) return undefined;
    const file = name.getSourceFile();
    const own = constantOf(file, name.text);
    if (own) return own;
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      const path = importedBy(
        file.fileName,
        (statement.moduleSpecifier as ts.StringLiteral).text,
      );
      if (!bindings || !ts.isNamedImports(bindings) || !has(path)) continue;
      for (const { name: local, propertyName } of bindings.elements)
        if (local.text === name.text)
          return readOnly(
            file,
            name.text,
            constantOf(treeOf(path), (propertyName ?? local).text),
          );
    }
    return undefined;
  }

  /** A path in plain values. */
  function pathOf(node: ts.Node, depth = 0): string | undefined {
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

  /** Each object's properties, found once; none while they are looked for. */
  const put = new Map<ts.Node, Map<string, ts.Node> | undefined>();
  /** An object's properties, a later one in place of an earlier; undefined
   * where it takes in what has no value here. */
  function propertiesOf(
    object: ts.ObjectLiteralExpression,
  ): Map<string, ts.Node> | undefined {
    if (put.has(object)) return put.get(object);
    put.set(object, undefined);
    const found = new Map<string, ts.Node>();
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        const value = ts.isIdentifier(property.expression)
          ? valueOf(property.expression)
          : property.expression;
        const inner =
          value && ts.isObjectLiteralExpression(value)
            ? propertiesOf(value)
            : undefined;
        if (!inner) return undefined;
        for (const [key, each] of inner) found.set(key, each);
        continue;
      }
      const { name } = property;
      if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name))
        return undefined;
      found.set(
        name.text,
        ts.isPropertyAssignment(property)
          ? plain(property.initializer)
          : ts.isShorthandPropertyAssignment(property)
            ? property.name
            : property,
      );
    }
    put.set(object, found);
    return found;
  }

  /** The objects that a config gives, alone or in a list: written in its
   * export, or constants. What a function is given alone stands for what it
   * gives, and a function for the one object it returns. */
  function objectsOf(config: string) {
    const found = new Set<ts.ObjectLiteralExpression>();
    const visit = (node: ts.Expression | undefined, depth = 0): void => {
      if (!node || depth > 20) return;
      const value = plain(node);
      const next = (each: ts.Expression | undefined) => visit(each, depth + 1);
      if (ts.isObjectLiteralExpression(value)) found.add(value);
      else if (ts.isIdentifier(value)) next(valueOf(value));
      else if (ts.isArrayLiteralExpression(value))
        for (const item of value.elements)
          next(ts.isSpreadElement(item) ? item.expression : item);
      else if (ts.isCallExpression(value)) {
        if (value.arguments.length === 1) next(value.arguments[0]);
      } else if (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
        next(returnedBy(value));
    };
    const { statements } = treeOf(config);
    const assigned = statements.filter(
      (statement): statement is ts.ExpressionStatement =>
        ts.isExpressionStatement(statement) &&
        /^(?:module\s*\.\s*)?exports\b/.test(statement.getText()),
    );
    for (const statement of statements)
      if (ts.isExportAssignment(statement)) visit(statement.expression);
    const [{ expression } = {}, ...more] = assigned;
    // Something is put into what it exports after all.
    if (!more.length && expression && ts.isBinaryExpression(expression))
      if (expression.left.getText() === "module.exports")
        visit(expression.right);
    return found;
  }
  /** Every text that is written in a config. */
  function textsIn(config: string): string[] {
    const found: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isStringLiteralLike(node)) found.push(node.text);
      else ts.forEachChild(node, visit);
    };
    visit(treeOf(config));
    return found;
  }
  return { valueOf, pathOf, propertiesOf, objectsOf, textsIn };
}

/** The file that a specifier names from another, as it is written. */
const importedBy = (file: string, specifier: string) =>
  posix.join(posix.dirname(file), specifier);

/** The files that a config's names may come from, by its text alone. */
export function namesImported(file: string, text: string): string[] {
  return [...text.matchAll(/\{[^{}]*\}\s*from\s*["']([^"']+)["']/g)].map(
    ([, specifier]) => importedBy(file, specifier!),
  );
}

/** An expression without what only the compiler reads. */
function plain(node: ts.Expression): ts.Expression {
  while (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    node = node.expression;
  return node;
}

/** What a function returns, where it has one `return`. */
function returnedBy(
  node: ts.ArrowFunction | ts.FunctionExpression,
): ts.Expression | undefined {
  if (!ts.isBlock(node.body)) return node.body;
  const found: ts.ReturnStatement[] = [];
  const visit = (each: ts.Node): void => {
    if (ts.isReturnStatement(each)) found.push(each);
    else if (!ts.isFunctionLike(each)) ts.forEachChild(each, visit);
  };
  visit(node.body);
  return found.length === 1 ? found[0]!.expression : undefined;
}

/** Whether something nearer than the file declares the name: a parameter or
 * a local, which hides the file's. */
function declaredWithin(name: ts.Identifier): boolean {
  const binds = (node: ts.BindingName): boolean =>
    ts.isIdentifier(node)
      ? node.text === name.text
      : node.elements.some(
          (each) => ts.isBindingElement(each) && binds(each.name),
        );
  for (let node: ts.Node = name; node.parent; node = node.parent) {
    const { parent } = node;
    if (
      ts.isFunctionLike(parent) &&
      parent.parameters.some((parameter) => binds(parameter.name))
    )
      return true;
    if (
      ts.isBlock(parent) &&
      parent.statements.some((statement) =>
        ts.isVariableStatement(statement)
          ? statement.declarationList.declarations.some((each) =>
              binds(each.name),
            )
          : ts.isFunctionDeclaration(statement) &&
            statement.name?.text === name.text,
      )
    )
      return true;
  }
  return false;
}

/** A name's value, unless it is an object or a list that its file may change. */
const readOnly = (
  file: ts.SourceFile,
  name: string,
  value: ts.Expression | undefined,
) =>
  value &&
  (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) &&
  !onlyRead(file, name)
    ? undefined
    : value;

/** Whether a file only reads the value of a name: nothing is put into it or
 * called on it, and no function has it that could change it. */
function onlyRead(file: ts.SourceFile, name: string): boolean {
  const reads = (node: ts.Node): boolean => {
    const { parent } = node;
    if (
      ts.isPropertyAccessExpression(parent) ||
      ts.isElementAccessExpression(parent)
    )
      return parent.expression !== node || reads(parent);
    if (ts.isCallExpression(parent))
      return (
        parent.expression !== node &&
        parent.arguments.length === 1 &&
        !ts.isExpressionStatement(parent.parent)
      );
    return !(
      (ts.isBinaryExpression(parent) &&
        parent.left === node &&
        parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment) ||
      // Under another name it could be changed.
      (ts.isVariableDeclaration(parent) && parent.initializer === node) ||
      ts.isPostfixUnaryExpression(parent) ||
      ts.isDeleteExpression(parent)
    );
  };
  const visit = (node: ts.Node): boolean =>
    ts.isIdentifier(node) && node.text === name
      ? !reads(node)
      : !!ts.forEachChild(node, visit);
  return !visit(file);
}
