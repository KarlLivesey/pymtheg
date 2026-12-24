// SPDX-License-Identifier: MIT
/**
 * The source of a missing build output, where a build config of the package
 * states both: one object of it names the output file and one source file, in
 * plain values. The config is read as text and never run, whatever tool it is
 * for; what it computes, or leaves to a pattern, is not stated.
 */
import { posix } from "node:path";
import ts from "typescript";
import { toVirtual } from "./project-paths.js";
import type { Manifest } from "./workspace.js";
import type { UnbuiltEntry } from "./workspace-entries.js";
import { below } from "./workspace-entries-configs.js";

const configName = /\.config\.[cm]?[jt]s$/;
const code = /\.[cm]?[jt]sx?$/;

/** One object of a build config: the files it names. */
interface Statement {
  readonly config: string;
  readonly sources: ReadonlySet<string>;
  readonly outputs: ReadonlySet<string>;
}

export function buildSources(
  manifests: readonly Manifest[],
  originals: ReadonlyMap<string, string>,
  /** The source that a compiler config writes to a path. */
  emittedFrom: (output: string) => UnbuiltEntry | undefined,
) {
  const packages = new Map(
    manifests.map((manifest) => [
      posix.dirname(toVirtual(manifest.path)),
      manifest,
    ]),
  );
  const has = (path: string) => originals.has(path.slice(1));
  const trees = new Map<string, ts.SourceFile>();
  const statements = new Map<string, readonly Statement[]>();

  function packageOf(file: string) {
    for (let dir = posix.dirname(file); ; dir = posix.dirname(dir)) {
      if (packages.has(dir)) return dir;
      if (dir === "/") return undefined;
    }
  }

  /** A package's build configs: `*.config.*` in its folder, and the files of
   * it that its scripts name. */
  function configsOf(root: string) {
    const found = new Set<string>();
    for (const file of originals.keys())
      if (configName.test(file) && posix.dirname("/" + file) === root)
        found.add("/" + file);
    const pending: unknown[] = [packages.get(root)!.json];
    for (const value of pending)
      if (value && typeof value === "object")
        pending.push(...(Object.values(value) as unknown[]));
      else if (typeof value === "string" && value.includes(" "))
        for (const word of value.split(/\s+/)) {
          // The script may have changed the folder before.
          const path = posix.join(root, word.replace(/^(?:\.\.?\/)+/, ""));
          if (code.test(word) && has(path)) found.add(path);
        }
    return found;
  }

  function treeOf(file: string) {
    let tree = trees.get(file);
    if (!tree)
      trees.set(
        file,
        (tree = ts.createSourceFile(
          file,
          originals.get(file.slice(1))!,
          ts.ScriptTarget.Latest,
          true,
        )),
      );
    return tree;
  }

  /** What a name stands for: a constant of the file, or of one it imports. */
  function valueOf(name: ts.Identifier): ts.Expression | undefined {
    const file = name.getSourceFile();
    for (const statement of file.statements) {
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & ts.NodeFlags.Const
      )
        for (const { name: own, initializer } of statement.declarationList
          .declarations)
          if (ts.isIdentifier(own) && own.text === name.text)
            return initializer;
      if (!ts.isImportDeclaration(statement)) continue;
      const bindings = statement.importClause?.namedBindings;
      const from = (statement.moduleSpecifier as ts.StringLiteral).text;
      const path = posix.join(posix.dirname(file.fileName), from);
      if (!bindings || !ts.isNamedImports(bindings) || !has(path)) continue;
      for (const { name: own, propertyName } of bindings.elements)
        if (own.text === name.text)
          return exported(path, (propertyName ?? own).text);
    }
    return undefined;
  }
  function exported(file: string, name: string): ts.Expression | undefined {
    for (const statement of treeOf(file).statements)
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & ts.NodeFlags.Const
      )
        for (const { name: own, initializer } of statement.declarationList
          .declarations)
          if (ts.isIdentifier(own) && own.text === name) return initializer;
    return undefined;
  }

  /** A path in plain values, from the folder a script runs in: the package's. */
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

  /** The files that one object names, in its own objects and lists too. */
  function filesIn(root: string, object: ts.ObjectLiteralExpression) {
    const sources = new Set<string>();
    const outputs = new Set<string>();
    const seen = new Set<ts.Node>();
    const read = (node: ts.Expression) => {
      if (seen.has(node)) return;
      seen.add(node);
      if (ts.isObjectLiteralExpression(node)) {
        for (const property of node.properties)
          if (ts.isPropertyAssignment(property)) read(property.initializer);
          else if (ts.isSpreadAssignment(property)) read(property.expression);
          else if (ts.isShorthandPropertyAssignment(property))
            read(property.name);
        return;
      }
      if (ts.isArrayLiteralExpression(node)) {
        for (const item of node.elements)
          read(ts.isSpreadElement(item) ? item.expression : item);
        return;
      }
      const path = pathOf(node);
      if (path === undefined) {
        const value = ts.isIdentifier(node) && valueOf(node);
        if (value) read(value);
        return;
      }
      const file = posix.resolve(root, path);
      if (!code.test(file) || !below(file, root)) return;
      if (has(file)) sources.add(file);
      else {
        const source = emittedFrom(file)?.source;
        if (source) sources.add("/" + source);
        else outputs.add(file);
      }
    };
    read(object);
    return { sources, outputs };
  }

  /** Whether each property of an object is written out, or a function. */
  function writtenOut(object: ts.ObjectLiteralExpression): boolean {
    const plain = (node: ts.Expression): boolean => {
      if (pathOf(node) !== undefined) return true;
      const value = ts.isIdentifier(node) ? valueOf(node) : node;
      return (
        !!value &&
        (ts.isObjectLiteralExpression(value) ||
          ts.isArrayLiteralExpression(value) ||
          ts.isFunctionLike(value) ||
          ts.isLiteralExpression(value) ||
          value.kind === ts.SyntaxKind.TrueKeyword ||
          value.kind === ts.SyntaxKind.FalseKeyword)
      );
    };
    return object.properties.every((property) => {
      if (ts.isPropertyAssignment(property)) return plain(property.initializer);
      if (ts.isShorthandPropertyAssignment(property))
        return plain(property.name);
      if (!ts.isSpreadAssignment(property)) return true;
      const value = ts.isIdentifier(property.expression)
        ? valueOf(property.expression)
        : property.expression;
      return (
        !!value && ts.isObjectLiteralExpression(value) && writtenOut(value)
      );
    });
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

  function read(root: string): readonly Statement[] {
    return [...configsOf(root)].flatMap((config) =>
      objectsOf(config)
        .filter(writtenOut)
        .map((object) => ({ config, ...filesIn(root, object) })),
    );
  }

  /** The source stated for a missing output, if all that state it agree. */
  function sourceOf(output: string): UnbuiltEntry | undefined {
    const root = packageOf(output);
    if (root === undefined || !code.test(output)) return undefined;
    let stated = statements.get(root);
    if (!stated) statements.set(root, (stated = read(root)));
    const by = stated.filter(({ outputs }) => outputs.has(output));
    const sources = new Set(by.flatMap((each) => [...each.sources]));
    const [source] = sources;
    return source && sources.size === 1
      ? {
          proof: "build-config",
          build: packages.get(root)!.path,
          assumed: true,
          config: by[0]!.config.slice(1),
          output: output.slice(1),
          source: source.slice(1),
        }
      : undefined;
  }
  return {
    sourceOf,
    /** Whether the package in this folder has a build config to state it. */
    configured: (root: string) =>
      packages.has(root) && configsOf(root).size > 0,
  };
}
