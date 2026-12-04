// SPDX-License-Identifier: MIT
import ts from "typescript";
import { rootDeclaration } from "./symbols.js";
import { isWriteTarget } from "./rename-dynamic.js";
import { isConstBinding, type Scope } from "./rename-scope.js";

// ----- factories by origin (createRequire, pathToFileURL) -----
export const MODULE = new Set(["module", "node:module"]);
const URL_MODULE = new Set(["url", "node:url"]);

/** Origin checks for the factories `classify` trusts. */
export interface Builtins {
  isBuiltin: (
    callee: ts.Expression,
    exported: string,
    modules: ReadonlySet<string>,
  ) => boolean;
  tamperedWith: (exported: string, modules: ReadonlySet<string>) => boolean;
  baseIsThisFile: (base: ts.Expression | undefined) => boolean;
}

/** `requireIsReal` classifies a `require` callee (cycles through `classify`). */
export function createBuiltins(
  scope: Scope,
  reassigned: ReadonlySet<string>,
  requireIsReal: (callee: ts.Identifier) => boolean,
): Builtins {
  const { file, esm, resolve } = scope;
  const fromModule = (
    specifier: ts.Expression | undefined,
    modules: ReadonlySet<string>,
  ) =>
    !!specifier &&
    ts.isStringLiteralLike(specifier) &&
    modules.has(specifier.text);
  /** `require("m")` with a real `require` and `m` in `modules`. */
  const realRequireOf = (
    expression: ts.Expression,
    modules: ReadonlySet<string> = MODULE,
  ): boolean => {
    let value = expression;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    return (
      ts.isCallExpression(value) &&
      ts.isIdentifier(value.expression) &&
      value.expression.text === "require" &&
      value.arguments.length === 1 &&
      fromModule(value.arguments[0], modules) &&
      requireIsReal(value.expression)
    );
  };
  /** An identifier bound to a Node builtin's module object (namespace/default import or const require). */
  const isModuleObject = (
    id: ts.Identifier,
    modules: ReadonlySet<string> = MODULE,
  ): boolean => {
    const declaration = resolve(id, id.text).declaration;
    if (!declaration) return false;
    if (ts.isNamespaceImport(declaration) || ts.isImportClause(declaration))
      return fromModule(
        ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier,
        modules,
      );
    return (
      ts.isVariableDeclaration(declaration) &&
      isConstBinding(declaration) &&
      !!declaration.initializer &&
      realRequireOf(declaration.initializer, modules)
    );
  };
  /**
   * Whether a callee provably is the builtin export `exported` of one of
   * `modules`, by origin and whatever its local name: a named import, a
   * destructured real `require`, or a member of the module object.
   */
  const isBuiltin = (
    callee: ts.Expression,
    exported: string,
    modules: ReadonlySet<string>,
  ): boolean => {
    let value = callee;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    if (ts.isPropertyAccessExpression(value))
      return (
        value.name.text === exported &&
        (ts.isIdentifier(value.expression)
          ? isModuleObject(value.expression, modules)
          : realRequireOf(value.expression, modules))
      );
    if (!ts.isIdentifier(value)) return false;
    const declaration = resolve(value, value.text).declaration;
    if (!declaration) return false;
    if (ts.isImportSpecifier(declaration))
      return (
        (declaration.propertyName ?? declaration.name).text === exported &&
        fromModule(
          ts.findAncestor(declaration, ts.isImportDeclaration)?.moduleSpecifier,
          modules,
        )
      );
    if (ts.isBindingElement(declaration) && isConstBinding(declaration)) {
      const key = declaration.propertyName ?? declaration.name;
      // Climb only through binding patterns (never past a parameter).
      const root = rootDeclaration(declaration);
      return (
        !!root &&
        ts.isIdentifier(key) &&
        key.text === exported &&
        ts.isObjectBindingPattern(declaration.parent) &&
        declaration.parent.parent === root &&
        !!root.initializer &&
        realRequireOf(root.initializer, modules)
      );
    }
    if (
      ts.isVariableDeclaration(declaration) &&
      isConstBinding(declaration) &&
      declaration.initializer
    ) {
      const init = declaration.initializer;
      return (
        ts.isPropertyAccessExpression(init) &&
        init.name.text === exported &&
        (ts.isIdentifier(init.expression)
          ? isModuleObject(init.expression, modules)
          : realRequireOf(init.expression, modules))
      );
    }
    return false;
  };

  /**
   * The base is provably this file's own location: `import.meta.url` or
   * `import.meta.filename` in an ES module whose `import.meta` the file never
   * writes; the wrapper's own, never written `__filename` in CommonJS; or
   * `pathToFileURL(<one of those>)` with `pathToFileURL` from `node:url`.
   */
  const baseIsThisFile = (base: ts.Expression | undefined): boolean => {
    if (!base) return false;
    let value = base;
    while (ts.isParenthesizedExpression(value)) value = value.expression;
    if (
      ts.isPropertyAccessExpression(value) &&
      ts.isMetaProperty(value.expression) &&
      value.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      (value.name.text === "url" || value.name.text === "filename")
    )
      return esm && !importMetaWritten();
    if (ts.isIdentifier(value) && value.text === "__filename")
      return (
        !esm &&
        !!resolve(value, "__filename").wrapper &&
        !reassigned.has("__filename")
      );
    if (ts.isCallExpression(value) && value.arguments.length === 1)
      return (
        isBuiltin(value.expression, "pathToFileURL", URL_MODULE) &&
        !tamperedWith("pathToFileURL", URL_MODULE) &&
        baseIsThisFile(value.arguments[0])
      );
    return false;
  };
  /** Any write to, mutator call on, or escape of `import.meta`. */
  let metaWritten: boolean | undefined;
  const importMetaWritten = (): boolean => {
    if (metaWritten !== undefined) return metaWritten;
    metaWritten = false;
    const scan = (node: ts.Node): void => {
      if (metaWritten) return;
      if (
        ts.isMetaProperty(node) &&
        node.keywordToken === ts.SyntaxKind.ImportKeyword
      ) {
        const parent = node.parent;
        const read =
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node &&
          !isWriteTarget(parent);
        if (!read) metaWritten = true;
      }
      ts.forEachChild(node, scan);
    };
    scan(file);
    return metaWritten;
  };
  /**
   * Whether this file could replace the builtin `exported`: a write to any
   * property of that name, an `Object.assign`/`defineProperty`-style call
   * mentioning it or given the module object, or the module object used as
   * anything but a member read.
   */
  const tamperMemo = new Map<string, boolean>();
  const tamperedWith = (
    exported: string,
    modules: ReadonlySet<string>,
  ): boolean => {
    const known = tamperMemo.get(exported);
    if (known !== undefined) return known;
    tamperMemo.set(exported, false);
    let tampered = false;
    const mutators = new Set([
      "assign",
      "defineProperty",
      "defineProperties",
      "set",
      "setPrototypeOf",
    ]);
    const mentions = (node: ts.Node): boolean => {
      let found = false;
      const visit = (child: ts.Node): void => {
        if (found) return;
        if (
          (ts.isStringLiteralLike(child) && child.text === exported) ||
          (ts.isIdentifier(child) && child.text === exported)
        )
          found = true;
        else ts.forEachChild(child, visit);
      };
      visit(node);
      return found;
    };
    const scan = (node: ts.Node): void => {
      if (tampered) return;
      if (
        (ts.isPropertyAccessExpression(node) && node.name.text === exported) ||
        (ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          node.argumentExpression.text === exported)
      )
        if (isWriteTarget(node)) tampered = true;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        if (
          ts.isPropertyAccessExpression(callee) &&
          mutators.has(callee.name.text) &&
          node.arguments.some(
            (argument) =>
              mentions(argument) ||
              (ts.isIdentifier(argument) && isModuleObject(argument, modules)),
          )
        )
          tampered = true;
      }
      // The module object used other than as `object.member` (read).
      if (
        ts.isIdentifier(node) &&
        !(
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.name === node
        ) &&
        !(
          (ts.isImportClause(node.parent) ||
            ts.isNamespaceImport(node.parent) ||
            ts.isVariableDeclaration(node.parent)) &&
          node.parent.name === node
        ) &&
        isModuleObject(node, modules)
      ) {
        const parent = node.parent;
        const memberRead =
          ts.isPropertyAccessExpression(parent) &&
          parent.expression === node &&
          !isWriteTarget(parent);
        if (!memberRead) tampered = true;
      }
      ts.forEachChild(node, scan);
    };
    scan(file);
    tamperMemo.set(exported, tampered);
    return tampered;
  };
  return { isBuiltin, tamperedWith, baseIsThisFile };
}
