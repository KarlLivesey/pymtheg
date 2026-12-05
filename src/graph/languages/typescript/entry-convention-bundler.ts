// SPDX-License-Identifier: MIT
/**
 * C-46: a bundler config (tsup, rollup, vite and similar) read as syntax or
 * JSON data for its entry lists, output folders and input/output pairs. No
 * build file is executed.
 */
import { posix } from "node:path";
import ts from "typescript";

const literalPath = /^(?:\.\/)?[\w@.+-]+(?:\/[\w@.+-]+)*$/;

interface EntryList {
  /** key → path for an object entry; undefined key for list entries. */
  entries: { key?: string; path: string }[];
}
export interface ConfigData {
  path: string;
  /** Undefined when an entry property exists but is not literal data. */
  lists: EntryList[] | undefined;
  dirs: string[];
  /**
   * A config object's `input` beside its `output.file` (rollup): that
   * output file is built from those entries.
   */
  pairs: { entries: EntryList; files: string[] }[];
}

/** The literal `file` paths of an `output` value (an object or a list of them). */
function outputFiles(value: ts.Expression): string[] {
  const objects = ts.isArrayLiteralExpression(value) ? value.elements : [value];
  const files: string[] = [];
  for (const item of objects)
    if (ts.isObjectLiteralExpression(item))
      for (const property of item.properties)
        if (
          ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) ||
            ts.isStringLiteral(property.name)) &&
          property.name.text === "file" &&
          ts.isStringLiteralLike(property.initializer) &&
          literalPath.test(property.initializer.text)
        )
          files.push(property.initializer.text.replace(/^\.\//, ""));
  return files;
}

type ConfigBinding =
  | { expression: ts.Expression; scope: ConfigBindings }
  | { json: Record<string, unknown> };
type ConfigBindings = ReadonlyMap<string, ConfigBinding>;

/** Read a string, a list or map of strings, or a lexical constant or wrapper
 * that supplies such data. Relative JSON imports can supply string fields. */
function entryData(
  value: ts.Expression,
  bindings: ConfigBindings,
  depth = 0,
): EntryList | undefined {
  if (depth > 4) return undefined;
  if (
    ts.isPropertyAccessExpression(value) &&
    ts.isIdentifier(value.expression)
  ) {
    const bound = bindings.get(value.expression.text);
    const field =
      bound && "json" in bound ? bound.json[value.name.text] : undefined;
    return typeof field === "string" && literalPath.test(field)
      ? { entries: [{ path: field }] }
      : undefined;
  }
  if (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value)
  )
    return entryData(value.expression, bindings, depth + 1);
  if (ts.isStringLiteralLike(value))
    return literalPath.test(value.text)
      ? { entries: [{ path: value.text }] }
      : undefined;
  if (ts.isArrayLiteralExpression(value)) {
    const entries = [];
    for (const item of value.elements) {
      if (!ts.isStringLiteralLike(item) || !literalPath.test(item.text))
        return undefined;
      entries.push({ path: item.text });
    }
    return entries.length ? { entries } : undefined;
  }
  if (ts.isObjectLiteralExpression(value)) {
    const entries = [];
    for (const item of value.properties) {
      if (
        !ts.isPropertyAssignment(item) ||
        !(ts.isIdentifier(item.name) || ts.isStringLiteral(item.name)) ||
        !ts.isStringLiteralLike(item.initializer) ||
        !literalPath.test(item.initializer.text)
      )
        return undefined;
      entries.push({ key: item.name.text, path: item.initializer.text });
    }
    return entries.length ? { entries } : undefined;
  }
  if (ts.isIdentifier(value)) {
    const bound = bindings.get(value.text);
    return bound && "expression" in bound
      ? entryData(bound.expression, bound.scope, depth + 1)
      : undefined;
  }
  if (ts.isCallExpression(value) && value.arguments.length === 1)
    return entryData(value.arguments[0]!, bindings, depth + 1);
  return undefined;
}

/** An expression without parentheses, `as`, `satisfies` and `!`. */
function skipOuter(expression: ts.Expression): ts.Expression {
  let value = expression;
  while (
    ts.isParenthesizedExpression(value) ||
    ts.isAsExpression(value) ||
    ts.isSatisfiesExpression(value) ||
    ts.isNonNullExpression(value)
  )
    value = value.expression;
  return value;
}
/** Read a bundler config's entry lists and output folders as syntax. */
export function readBundlerConfig(
  path: string,
  text: string,
  readFile: (path: string) => string | undefined = () => undefined,
): ConfigData {
  const json = path.endsWith(".json");
  const source = json
    ? ts.parseJsonText(path, text)
    : ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const topLevel = new Map<string, ConfigBinding>();
  if (!json)
    for (const statement of source.statements)
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & ts.NodeFlags.Const
      )
        for (const declaration of statement.declarationList.declarations)
          if (ts.isIdentifier(declaration.name) && declaration.initializer)
            topLevel.set(declaration.name.text, {
              expression: declaration.initializer,
              scope: topLevel,
            });
  // Names bound to a relative JSON file, read as data (`pkg.source`).
  const bindJson = (name: string, specifier: string) => {
    if (!specifier.startsWith(".") || !specifier.endsWith(".json")) return;
    const text = readFile(posix.join(posix.dirname(path), specifier));
    if (text === undefined) return;
    try {
      const value: unknown = JSON.parse(text);
      if (value && typeof value === "object")
        topLevel.set(name, { json: value as Record<string, unknown> });
    } catch {
      // Unparseable JSON binds no name.
    }
  };
  if (!path.endsWith(".json"))
    for (const statement of source.statements) {
      if (
        ts.isImportDeclaration(statement) &&
        statement.importClause?.name &&
        ts.isStringLiteral(statement.moduleSpecifier)
      )
        bindJson(
          statement.importClause.name.text,
          statement.moduleSpecifier.text,
        );
      if (ts.isVariableStatement(statement))
        for (const declaration of statement.declarationList.declarations) {
          const init = declaration.initializer;
          if (
            ts.isIdentifier(declaration.name) &&
            init &&
            ts.isCallExpression(init) &&
            ts.isIdentifier(init.expression) &&
            init.expression.text === "require" &&
            init.arguments.length === 1 &&
            ts.isStringLiteral(init.arguments[0]!)
          )
            bindJson(declaration.name.text, init.arguments[0].text);
        }
    }
  const lists: EntryList[] = [];
  const dirs = new Set<string>();
  const pairs: ConfigData["pairs"] = [];
  let opaque = false;
  const ENTRY_KEYS = new Set(["entry", "entries", "input"]);
  const configCallbacks = new Set<ts.Node>();
  const callbackData = new Map<ts.Expression, ConfigBindings>();
  const visit = (node: ts.Node, enclosing: ConfigBindings | undefined) => {
    // Follow the callback's returned data below. Defaults and unused locals
    // may contain config-shaped objects that the bundler never receives.
    if (configCallbacks.has(node)) return;
    const bindings = ts.isFunctionLike(node) ? undefined : enclosing;
    // A spread with no own entry list after it may bring the entry from
    // elsewhere (changesets' `defineConfig({ ...baseConfig })`): not data
    // (C-46 review 6).
    if (ts.isObjectLiteralExpression(node)) {
      const lastSpread = node.properties.findLastIndex(ts.isSpreadAssignment);
      if (
        lastSpread >= 0 &&
        !node.properties
          .slice(lastSpread + 1)
          .some(
            (property) =>
              ts.isPropertyAssignment(property) &&
              (ts.isIdentifier(property.name) ||
                ts.isStringLiteral(property.name)) &&
              ENTRY_KEYS.has(property.name.text),
          )
      )
        opaque = true;
    }
    // A Vite library's `fileName` (a function, or any name but the default)
    // can write an entry under another name (`cli` as `dist/index.js`):
    // which entry an output comes from is not data (Sol 6.2).
    if (
      ts.isObjectLiteralExpression(node) &&
      node.properties.some(
        (property) =>
          (ts.isPropertyAssignment(property) ||
            ts.isMethodDeclaration(property) ||
            ts.isShorthandPropertyAssignment(property)) &&
          property.name !== undefined &&
          (ts.isIdentifier(property.name) ||
            ts.isStringLiteral(property.name)) &&
          property.name.text === "fileName",
      ) &&
      node.properties.some(
        (property) =>
          ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(property.name) ||
            ts.isStringLiteral(property.name)) &&
          property.name.text === "entry",
      )
    )
      opaque = true;
    // Rollup's and Rolldown's `entryFileNames` (and tsdown's `outputOptions`
    // copy of it): a function, or a pattern other than `[name]` and an
    // extension, names an entry's output otherwise than by its key, so which
    // entry an output comes from is not data (the Rollup form of Vite's
    // `fileName`; Vitest's `(chunk) => …`).
    if (
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      node.name.text === "entryFileNames" &&
      !(
        ts.isPropertyAssignment(node) &&
        ts.isStringLiteralLike(node.initializer) &&
        /^\[name\](?:\.[\w-]+)+$/.test(node.initializer.text)
      )
    )
      opaque = true;
    if (ts.isObjectLiteralExpression(node)) {
      const named = (key: string) =>
        node.properties.find(
          (property): property is ts.PropertyAssignment =>
            ts.isPropertyAssignment(property) &&
            (ts.isIdentifier(property.name) ||
              ts.isStringLiteral(property.name)) &&
            property.name.text === key,
        );
      const input = named("input");
      const output = named("output");
      const entries =
        input && bindings && entryData(input.initializer, bindings);
      const files = output ? outputFiles(output.initializer) : [];
      if (entries && files.length) pairs.push({ entries, files });
    }
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))
    ) {
      const name = node.name.text;
      if (name === "entry" || name === "entries" || name === "input") {
        const data = bindings && entryData(node.initializer, bindings);
        if (data) lists.push(data);
        else opaque = true;
      } else if (
        (name === "dir" || name === "outDir" || name === "outdir") &&
        ts.isStringLiteralLike(node.initializer) &&
        literalPath.test(node.initializer.text)
      )
        dirs.add(node.initializer.text.replace(/^\.\//, "").replace(/\/$/, ""));
    }
    ts.forEachChild(node, (child) => visit(child, bindings));
  };
  // The exported config must reach an object or array literal through calls
  // and local constants; `defineConfig(baseConfig)` with `baseConfig`
  // imported says nothing of its entry: not data (C-46 review 6).
  if (!json) {
    const literal = (
      expression: ts.Expression,
      depth = 0,
      bindings: ConfigBindings = topLevel,
    ): boolean => {
      if (depth > 8) return false;
      const value = skipOuter(expression);
      if (ts.isObjectLiteralExpression(value)) {
        if (bindings !== topLevel) callbackData.set(value, bindings);
        return true;
      }
      if (ts.isArrayLiteralExpression(value))
        return value.elements.every((item) =>
          literal(item, depth + 1, bindings),
        );
      if (ts.isCallExpression(value))
        return (
          value.arguments.length > 0 &&
          value.arguments.every((argument) =>
            literal(argument, depth + 1, bindings),
          )
        );
      if (ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
        const local = new Map(bindings);
        const shadow = (name: ts.BindingName) => {
          if (ts.isIdentifier(name)) local.delete(name.text);
          else
            for (const element of name.elements)
              if (ts.isBindingElement(element)) shadow(element.name);
        };
        for (const parameter of value.parameters) shadow(parameter.name);
        if (ts.isFunctionExpression(value) && value.name) shadow(value.name);
        configCallbacks.add(value);
        if (!ts.isBlock(value.body))
          return literal(value.body, depth + 1, local);
        // The return must be straight-line data, with optional local constants.
        const statements = value.body.statements;
        const last = statements.at(-1);
        if (!last || !ts.isReturnStatement(last) || !last.expression)
          return false;
        for (const statement of statements.slice(0, -1)) {
          if (
            !ts.isVariableStatement(statement) ||
            !(statement.declarationList.flags & ts.NodeFlags.Const)
          )
            return false;
          for (const declaration of statement.declarationList.declarations) {
            if (!ts.isIdentifier(declaration.name) || !declaration.initializer)
              return false;
            local.set(declaration.name.text, {
              expression: declaration.initializer,
              scope: local,
            });
          }
        }
        return literal(last.expression, depth + 1, local);
      }
      if (ts.isIdentifier(value)) {
        const bound = bindings.get(value.text);
        return (
          !!bound &&
          "expression" in bound &&
          literal(bound.expression, depth + 1, bound.scope)
        );
      }
      return false;
    };
    for (const statement of source.statements) {
      const exported = ts.isExportAssignment(statement)
        ? statement.expression
        : ts.isExpressionStatement(statement) &&
            ts.isBinaryExpression(statement.expression) &&
            statement.expression.operatorToken.kind ===
              ts.SyntaxKind.EqualsToken &&
            statement.expression.left.getText(source) === "module.exports"
          ? statement.expression.right
          : undefined;
      if (exported && !literal(exported)) opaque = true;
    }
  }
  visit(source, topLevel);
  for (const [value, bindings] of callbackData) visit(value, bindings);
  return {
    path,
    lists: opaque ? undefined : lists,
    dirs: [...dirs],
    pairs,
  };
}
