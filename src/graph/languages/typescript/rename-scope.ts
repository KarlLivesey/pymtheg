// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * JavaScript scoping for `classify` (rename.ts): strictness, declarations
 * and which binding an occurrence of a name resolves to, per parsed file.
 */
export const NAMES = ["require", "module", "exports"] as const;
export type Name = (typeof NAMES)[number];
/** All parameters of Node's CommonJS wrapper function that matter here. */
export const WRAPPER_PARAMS = new Set<string>([
  ...NAMES,
  "__filename",
  "__dirname",
]);
export const LEXICAL =
  ts.NodeFlags.Let | ts.NodeFlags.Const | ts.NodeFlags.Using;

export interface Binding {
  /** The declaring node; absent for the module system's own binding. */
  declaration?: ts.Node;
  /** The node whose environment holds the binding. */
  scope: ts.Node;
  /** CommonJS wrapper parameter (possibly re-declared by a top-level `var`). */
  wrapper?: boolean;
  /** A name with no declaration in an ES module. */
  free?: boolean;
  /** Whether the binding can be assigned (direct `eval` can then reassign it). */
  mutable: boolean;
}

const isFunctionScope = (node: ts.Node): node is ts.FunctionLikeDeclaration =>
  ts.isFunctionLike(node) && !!(node as ts.FunctionLikeDeclaration).body;
export const bindingNames = (name: ts.BindingName): ts.Identifier[] =>
  ts.isIdentifier(name)
    ? [name]
    : name.elements.flatMap((element) =>
        ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
      );
const unlabel = (statement: ts.Statement): ts.Statement => {
  let current = statement;
  while (ts.isLabeledStatement(current)) current = current.statement;
  return current;
};
/** The declaration list a variable binding (simple or destructured) belongs to. */
export const listOf = (
  node: ts.Node,
): ts.VariableDeclarationList | undefined => {
  let current: ts.Node = node;
  while (
    ts.isBindingElement(current) ||
    ts.isObjectBindingPattern(current) ||
    ts.isArrayBindingPattern(current)
  )
    current = current.parent;
  return ts.isVariableDeclaration(current) &&
    ts.isVariableDeclarationList(current.parent)
    ? current.parent
    : undefined;
};
export const isConstBinding = (node: ts.Node) =>
  !!((listOf(node)?.flags ?? 0) & ts.NodeFlags.Const);
export const contains = (outer: ts.Node, inner: ts.Node) =>
  inner.pos >= outer.pos && inner.end <= outer.end;

/** The resolution operations `classify` uses over one parsed file. */
export interface Scope {
  file: ts.SourceFile;
  esm: boolean;
  isStrict: (node: ts.Node) => boolean;
  resolve: (occurrence: ts.Identifier, name: string) => Binding;
  /** The function, static block or file whose `var` scope holds `node`. */
  varScopeOf: (node: ts.Node) => ts.Node;
}

export function createScope(file: ts.SourceFile, esm: boolean): Scope {
  // ----- strictness -----
  const useStrict = (statements: readonly ts.Statement[]) => {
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
  };
  const strictMemo = new Map<ts.Node, boolean>();
  const isStrict = (node: ts.Node): boolean => {
    if (esm) return true;
    const known = strictMemo.get(node);
    if (known !== undefined) return known;
    let result: boolean;
    if (ts.isSourceFile(node)) result = useStrict(node.statements);
    else if (ts.isClassLike(node)) result = true;
    else if (
      isFunctionScope(node) &&
      node.body &&
      ts.isBlock(node.body) &&
      useStrict(node.body.statements)
    )
      result = true;
    else result = isStrict(node.parent);
    strictMemo.set(node, result);
    return result;
  };

  // ----- declarations -----
  /** let/const/class (and, when asked, function) declarations directly in a statement list. */
  const lexicalIn = (
    statements: readonly ts.Statement[],
    name: string,
    functions: boolean,
  ): ts.Node | undefined => {
    for (const raw of statements) {
      const statement = unlabel(raw);
      if (
        ts.isVariableStatement(statement) &&
        statement.declarationList.flags & LEXICAL
      )
        for (const declaration of statement.declarationList.declarations)
          for (const id of bindingNames(declaration.name))
            if (id.text === name) return id.parent;
      if (ts.isClassDeclaration(statement) && statement.name?.text === name)
        return statement;
      if (
        functions &&
        ts.isFunctionDeclaration(statement) &&
        statement.name?.text === name
      )
        return statement;
    }
    return undefined;
  };
  // Many uses of the same name climb through the same enclosing body.
  // Remember its last lookup, including a miss, for this parsed file only.
  const lastVar = new WeakMap<
    ts.Node,
    { name: string; found: ts.Node | undefined }
  >();
  /** `var` bindings anywhere in a var scope, not crossing nested functions or static blocks. */
  const varIn = (root: ts.Node, name: string): ts.Node | undefined => {
    const previous = lastVar.get(root);
    if (previous?.name === name) return previous.found;
    let found: ts.Node | undefined;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (
        node !== root &&
        (isFunctionScope(node) || ts.isClassStaticBlockDeclaration(node))
      )
        return;
      if (ts.isClassLike(node) && node !== root) {
        // Heritage and computed keys run in the enclosing scope; members do not.
        node.heritageClauses?.forEach(visit);
        for (const member of node.members)
          if (member.name && ts.isComputedPropertyName(member.name))
            visit(member.name);
        return;
      }
      if (ts.isVariableDeclarationList(node) && !(node.flags & LEXICAL))
        for (const declaration of node.declarations)
          for (const id of bindingNames(declaration.name))
            if (id.text === name && !found) found = id.parent;
      ts.forEachChild(node, visit);
    };
    visit(root);
    lastVar.set(root, { name, found });
    return found;
  };
  const topFunction = (statements: readonly ts.Statement[], name: string) =>
    statements
      .map(unlabel)
      .find(
        (statement): statement is ts.FunctionDeclaration =>
          ts.isFunctionDeclaration(statement) && statement.name?.text === name,
      );
  const parameterNamed = (fn: ts.SignatureDeclaration, name: string) =>
    fn.parameters.find((parameter) =>
      bindingNames(parameter.name).some((id) => id.text === name),
    );

  /**
   * Annex B.3.2.1: in sloppy function code a function declaration directly in
   * a block or case clause also binds a `var` in the function scope, unless
   * the name is a parameter or replacing it with `var` would conflict with an
   * enclosing lexical declaration of the same name.
   */
  const annexB = (fn: ts.FunctionLikeDeclaration, name: string) => {
    const body = fn.body;
    if (!body || !ts.isBlock(body) || isStrict(fn) || parameterNamed(fn, name))
      return undefined;
    let hoisted: ts.Node | undefined;
    const visit = (node: ts.Node): void => {
      if (hoisted || isFunctionScope(node) || ts.isClassLike(node)) {
        if (
          !hoisted &&
          ts.isFunctionDeclaration(node) &&
          node.name?.text === name &&
          node.body &&
          !node.asteriskToken &&
          !ts
            .getModifiers(node)
            ?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword)
        ) {
          let holder: ts.Node = node.parent;
          while (ts.isLabeledStatement(holder)) holder = holder.parent;
          if (
            holder !== body &&
            (ts.isBlock(holder) ||
              ts.isCaseClause(holder) ||
              ts.isDefaultClause(holder) ||
              // B.3.4: a function declaration as an `if` branch (no braces)
              // behaves as if it were in a block of its own.
              (ts.isIfStatement(holder) &&
                (holder.thenStatement === node ||
                  holder.elseStatement === node))) &&
            !conflicts(node, holder, body, name)
          )
            hoisted = node;
        }
        return;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return hoisted;
  };
  /** Would `var name` here conflict with a lexical `name` up to the function body? */
  const conflicts = (
    declaration: ts.Node,
    holder: ts.Node,
    body: ts.Block,
    name: string,
  ) => {
    for (let scope: ts.Node = holder; ; scope = scope.parent) {
      const statements = ts.isBlock(scope)
        ? scope.statements
        : ts.isCaseClause(scope) || ts.isDefaultClause(scope)
          ? scope.parent.clauses.flatMap((clause) => [...clause.statements])
          : ts.isCaseBlock(scope)
            ? scope.clauses.flatMap((clause) => [...clause.statements])
            : undefined;
      // The function itself is a lexical declaration of its own block: ignore it.
      if (statements) {
        const lexical = lexicalIn(statements, name, false);
        if (lexical) return true;
        // Another block-level function of the same name in an enclosing
        // block is a lexical declaration there (the function body's own
        // top-level functions are var-scoped and do not conflict).
        const sibling = statements
          .map(unlabel)
          .some(
            (s) =>
              s !== declaration &&
              ts.isFunctionDeclaration(s) &&
              s.name?.text === name,
          );
        // Duplicates in the declaration's own list (the block, or for a case
        // clause the whole case block) are allowed in sloppy code.
        const ownList =
          scope === holder ||
          ((ts.isCaseClause(holder) || ts.isDefaultClause(holder)) &&
            scope === holder.parent);
        if (sibling && scope !== body && !ownList) return true;
      }
      if (
        (ts.isForStatement(scope) ||
          ts.isForInStatement(scope) ||
          ts.isForOfStatement(scope)) &&
        scope.initializer &&
        ts.isVariableDeclarationList(scope.initializer) &&
        scope.initializer.flags & LEXICAL &&
        scope.initializer.declarations.some((d) =>
          bindingNames(d.name).some((id) => id.text === name),
        )
      )
        return true;
      if (
        ts.isCatchClause(scope) &&
        scope.variableDeclaration &&
        !ts.isIdentifier(scope.variableDeclaration.name) &&
        bindingNames(scope.variableDeclaration.name).some(
          (id) => id.text === name,
        )
      )
        return true;
      if (scope === body) return false;
    }
  };

  // ----- resolution -----
  // File scope is shared by every occurrence that reaches it. Its bindings
  // depend only on the parsed file, its module mode and the queried name.
  const fileBindings = new Map<string, Binding>();
  const resolveFile = (node: ts.SourceFile, name: string): Binding => {
    if (esm) {
      for (const statement of node.statements) {
        if (ts.isImportDeclaration(statement) && statement.importClause) {
          const clause = statement.importClause;
          if (clause.name?.text === name)
            return { declaration: clause, scope: node, mutable: false };
          const bindings = clause.namedBindings;
          if (
            bindings &&
            ts.isNamespaceImport(bindings) &&
            bindings.name.text === name
          )
            return { declaration: bindings, scope: node, mutable: false };
          if (bindings && ts.isNamedImports(bindings)) {
            const element = bindings.elements.find((e) => e.name.text === name);
            if (element)
              return { declaration: element, scope: node, mutable: false };
          }
        }
        if (
          ts.isImportEqualsDeclaration(statement) &&
          statement.name.text === name
        )
          return { declaration: statement, scope: node, mutable: false };
      }
      const declared =
        lexicalIn(node.statements, name, true) ?? varIn(node, name);
      if (declared)
        return {
          declaration: declared,
          scope: node,
          mutable:
            !isConstBinding(declared) && !ts.isClassDeclaration(declared),
        };
      return { scope: node, free: true, mutable: true };
    }
    // CommonJS: the file body is Node's wrapper function body, whose
    // parameters include `exports`, `require` and `module`. Annex B never
    // hoists a parameter name; a top-level `let`/`const`/`class` of one
    // is an early error; a top-level `function` replaces its value; a
    // top-level `var` re-declares the same binding.
    const lexical = lexicalIn(node.statements, name, false);
    if (lexical) return { declaration: lexical, scope: node, mutable: true };
    const fn = topFunction(node.statements, name);
    if (fn) return { declaration: fn, scope: node, mutable: true };
    if (WRAPPER_PARAMS.has(name))
      return { scope: node, wrapper: true, mutable: true };
    const declared = varIn(node, name);
    if (declared) return { declaration: declared, scope: node, mutable: true };
    return { scope: node, free: true, mutable: true };
  };

  const resolve = (occurrence: ts.Identifier, name: string): Binding => {
    let child: ts.Node = occurrence;
    for (let node = occurrence.parent; node; child = node, node = node.parent) {
      if (ts.isBlock(node) || ts.isModuleBlock(node)) {
        // A function body's own top-level functions are var-scoped (below).
        const isBody =
          (isFunctionScope(node.parent) && node.parent.body === node) ||
          ts.isClassStaticBlockDeclaration(node.parent);
        const lexical = lexicalIn(node.statements, name, !isBody);
        if (lexical)
          return {
            declaration: lexical,
            scope: node,
            mutable:
              !isConstBinding(lexical) && !ts.isClassDeclaration(lexical),
          };
      } else if (
        ts.isIfStatement(node) &&
        (child === node.thenStatement || child === node.elseStatement) &&
        ts.isFunctionDeclaration(child) &&
        child.name?.text === name &&
        occurrence !== child.name
      ) {
        // B.3.4: the branch function's implicit block binds its name.
        return { declaration: child, scope: child, mutable: true };
      } else if (ts.isCaseBlock(node)) {
        const lexical = lexicalIn(
          node.clauses.flatMap((clause) => [...clause.statements]),
          name,
          true,
        );
        if (lexical)
          return {
            declaration: lexical,
            scope: node,
            mutable:
              !isConstBinding(lexical) && !ts.isClassDeclaration(lexical),
          };
      } else if (ts.isCatchClause(node)) {
        const variable = node.variableDeclaration;
        if (variable && child === node.block)
          for (const id of bindingNames(variable.name))
            if (id.text === name)
              return { declaration: id.parent, scope: node, mutable: true };
      } else if (
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node)
      ) {
        const initializer = node.initializer;
        if (
          initializer &&
          ts.isVariableDeclarationList(initializer) &&
          initializer.flags & LEXICAL
        )
          for (const declaration of initializer.declarations)
            for (const id of bindingNames(declaration.name))
              if (id.text === name)
                return {
                  declaration: id.parent,
                  scope: node,
                  mutable: !(initializer.flags & ts.NodeFlags.Const),
                };
      } else if (ts.isClassStaticBlockDeclaration(node)) {
        const declared =
          topFunction(node.body.statements, name) ?? varIn(node, name);
        if (declared)
          return { declaration: declared, scope: node, mutable: true };
      } else if (isFunctionScope(node)) {
        const inParameters = node.parameters.some((p) => contains(p, child));
        if (!inParameters && child === node.body && ts.isBlock(node.body)) {
          const declared =
            topFunction(node.body.statements, name) ??
            varIn(node.body, name) ??
            annexB(node, name);
          if (declared)
            return { declaration: declared, scope: node, mutable: true };
        }
        // A computed name or decorator is evaluated in the enclosing scope:
        // neither the parameters nor the body are visible to it.
        const parameter =
          inParameters || child === node.body
            ? parameterNamed(node, name)
            : undefined;
        if (parameter)
          for (const id of bindingNames(parameter.name))
            if (id.text === name)
              return { declaration: id.parent, scope: node, mutable: true };
        if (
          ts.isFunctionExpression(node) &&
          node.name?.text === name &&
          child !== node.name
        )
          return { declaration: node, scope: node, mutable: false };
      } else if (ts.isClassLike(node)) {
        // Class decorators run outside the class scope; computed keys inside it.
        if (
          node.name?.text === name &&
          child !== node.name &&
          !ts.isDecorator(child)
        )
          return { declaration: node, scope: node, mutable: false };
      } else if (ts.isSourceFile(node)) {
        let binding = fileBindings.get(name);
        if (!binding) {
          binding = resolveFile(node, name);
          fileBindings.set(name, binding);
        }
        return binding;
      }
    }
    return { scope: file, free: true, mutable: true };
  };
  const varScopeOf = (node: ts.Node): ts.Node => {
    let current = node.parent;
    while (
      current &&
      !isFunctionScope(current) &&
      !ts.isClassStaticBlockDeclaration(current) &&
      !ts.isSourceFile(current)
    )
      current = current.parent;
    return current ?? file;
  };
  return { file, esm, isStrict, resolve, varScopeOf };
}
