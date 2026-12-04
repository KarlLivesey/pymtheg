// SPDX-License-Identifier: MIT
import ts from "typescript";
import { bindingSpecifier } from "./symbols.js";

/**
 * A symbol and the aliases it resolves through, as the compiler resolves
 * them, plus at each binding the bound module's `export =` symbol (the
 * compiler's own step goes straight through it to the final target).
 */
export function aliasChain(
  checker: ts.TypeChecker,
  symbol: ts.Symbol,
  step?: () => void,
): ts.Symbol[] {
  const chain: ts.Symbol[] = [];
  let current: ts.Symbol | undefined = symbol;
  for (let steps = 0; current && steps < 64; steps++) {
    step?.();
    chain.push(current);
    if (!(current.flags & ts.SymbolFlags.Alias)) break;
    const specifier = bindingSpecifier(current, step);
    if (specifier) {
      let module: ts.Symbol | undefined;
      try {
        module = checker.getSymbolAtLocation(specifier);
      } catch (error) {
        // C-47: a stack overflow is not "no module": the caller's own
        // overflow rule decides (a shorter chain could miss a seed).
        if (error instanceof RangeError) throw error;
        module = undefined;
      }
      const equals = module?.exports?.get("export=" as ts.__String);
      if (equals && !chain.includes(equals))
        for (const alias of aliasChain(checker, equals, step)) {
          step?.();
          if (!chain.includes(alias)) chain.push(alias);
        }
    }
    let next: ts.Symbol | undefined;
    try {
      next = checker.getImmediateAliasedSymbol(current);
    } catch (error) {
      if (error instanceof RangeError) throw error;
      next = undefined;
    }
    if (!next || next === current || chain.includes(next)) break;
    current = next;
  }
  return chain;
}

/** The parts of a declaration its meaning depends on, by kind (one entry per kind). */
export const DEPENDENCIES: Record<
  string,
  (node: ts.Node, checker: ts.TypeChecker) => ts.Node[]
> = {
  /** `x: T`, `p: T`, `prop: T`. */
  annotation: (node) =>
    (ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isPropertySignature(node)) &&
    node.type
      ? [node.type]
      : [],
  /** `type Y = …`. */
  aliasBody: (node) => (ts.isTypeAliasDeclaration(node) ? [node.type] : []),
  /** `extends`/`implements` of a class or interface (every merged declaration). */
  heritage: (node) =>
    (ts.isClassLike(node) || ts.isInterfaceDeclaration(node)) &&
    node.heritageClauses
      ? [...node.heritageClauses]
      : [],
  /** Initialisers, for inferred types (also of a destructured binding). */
  initializer: (node) => {
    // `for (const job of jobs)`: the iterated expression.
    if (
      ts.isVariableDeclaration(node) &&
      !node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      (ts.isForOfStatement(node.parent.parent) ||
        ts.isForInStatement(node.parent.parent))
    )
      return [node.parent.parent.expression];
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isPropertyDeclaration(node)) &&
      node.initializer
    )
      return [node.initializer];
    if (ts.isBindingElement(node)) {
      let holder: ts.Node = node;
      while (
        ts.isBindingElement(holder) ||
        ts.isObjectBindingPattern(holder) ||
        ts.isArrayBindingPattern(holder)
      )
        holder = holder.parent;
      return ts.isVariableDeclaration(holder) && holder.initializer
        ? [holder.initializer]
        : [];
    }
    return [];
  },
  /** A declared return type. */
  returnType: (node) =>
    ts.isFunctionLike(node) && node.type ? [node.type] : [],
  /** An inferred return: the returned expressions (not of nested functions). */
  inferredReturn: (node) => {
    if (!ts.isFunctionLike(node) || node.type) return [];
    const body = (node as ts.FunctionLikeDeclaration).body;
    if (!body) return [];
    if (!ts.isBlock(body)) return [body];
    const found: ts.Node[] = [];
    const visit = (child: ts.Node): void => {
      if (ts.isFunctionLike(child) || ts.isClassLike(child)) return;
      if (ts.isReturnStatement(child) && child.expression)
        found.push(child.expression);
      ts.forEachChild(child, visit);
    };
    ts.forEachChild(body, visit);
    return found;
  },
  /** `export = …`, `module.exports = …`, `exports.x = …`. */
  exportEquals: (node) =>
    (ts.isExportAssignment(node) && node.isExportEquals) ||
    (ts.isBinaryExpression(node) && isCommonJsExport(node.left))
      ? [ts.isExportAssignment(node) ? node.expression : node.right]
      : [],
  /** `export default …`. */
  defaultExport: (node) =>
    ts.isExportAssignment(node) && !node.isExportEquals
      ? [node.expression]
      : [],
  /**
   * An unannotated parameter of a callback takes its type from the call it
   * is passed to (`list.map((job) => …)`): the callee and its receiver.
   */
  contextual: (node, checker) => {
    if (!ts.isParameter(node) || node.type) return [];
    const fn = node.parent;
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return [];
    const parts: ts.Node[] = [];
    let holder: ts.Node = fn;
    while (ts.isParenthesizedExpression(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (
      (ts.isCallExpression(call) || ts.isNewExpression(call)) &&
      call.expression !== holder
    )
      // The callee (its receiver's type arguments reach it when the
      // callee's declared type uses them, as `Array<T>.map` does).
      parts.push(call.expression);
    // The declaration of the contextual type itself (a listener's function
    // type in an interface, say), which names the parameter's type.
    let contextual: ts.Type | undefined;
    try {
      contextual = checker.getContextualType(fn);
    } catch (error) {
      // C-47: a stack overflow is not "no contextual type".
      if (error instanceof RangeError) throw error;
      contextual = undefined;
    }
    for (const type of contextual?.isUnion()
      ? contextual.types
      : contextual
        ? [contextual]
        : [])
      for (const symbol of [type.getSymbol(), type.aliasSymbol])
        for (const declaration of symbol?.declarations ?? [])
          if (!declaration.getSourceFile().isDeclarationFile)
            parts.push(declaration);
    return parts;
  },
  /** In a JS file, a JSDoc `@type` or `@returns` type, and a `@typedef`. */
  jsdoc: (node) => {
    if (ts.isJSDocTypedefTag(node) || ts.isJSDocCallbackTag(node))
      return node.typeExpression ? [node.typeExpression] : [];
    if (!/\.(c|m)?jsx?$/.test(node.getSourceFile().fileName)) return [];
    const parts: ts.Node[] = [];
    const type = ts.getJSDocType(node);
    if (type) parts.push(type);
    if (ts.isFunctionLike(node)) {
      const returned = ts.getJSDocReturnType(node);
      if (returned) parts.push(returned);
    }
    return parts;
  },
  /** A generic constraint or default. */
  typeParameter: (node) =>
    ts.isTypeParameterDeclaration(node)
      ? [node.constraint, node.default].filter(
          (part): part is ts.TypeNode => !!part,
        )
      : [],
};

const isCommonJsExport = (left: ts.Node): boolean =>
  (ts.isPropertyAccessExpression(left) &&
    ts.isIdentifier(left.expression) &&
    left.expression.text === "module" &&
    left.name.text === "exports") ||
  (ts.isPropertyAccessExpression(left) &&
    ((ts.isIdentifier(left.expression) && left.expression.text === "exports") ||
      isCommonJsExport(left.expression)));

/**
 * The symbol a declaration binds, for the seed walk: the binder's own symbol
 * (every import, re-export, `import =` and `require` binding has one), or a
 * CommonJS export assignment's. Never a name the checker must resolve in an
 * arbitrary expression: resolving every member access of a program asks the
 * checker for each one's type (a single member access on a cross-product of
 * unions and intersections exhausted the heap, see docs/changes/C-13.md).
 */
export function aliasDeclared(
  node: ts.Node,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  const bound = (node as { symbol?: ts.Symbol }).symbol;
  if (bound) return bound;
  if (ts.isBinaryExpression(node) && isCommonJsExport(node.left))
    return checker.getSymbolAtLocation(node.left);
  return undefined;
}

/** The symbol a declaration (or a CommonJS export assignment) defines. */
export function symbolOfDeclaration(
  node: ts.Node,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  const bound = (node as { symbol?: ts.Symbol }).symbol;
  if (bound) return bound;
  if (ts.isBinaryExpression(node))
    return checker.getSymbolAtLocation(node.left);
  const name = (node as ts.NamedDeclaration).name;
  return name ? checker.getSymbolAtLocation(name) : undefined;
}

/**
 * The causes recorded for a symbol, also through its declarations: a member
 * of an instantiated generic type is a new symbol whose declarations are the
 * original ones.
 */
/**
 * Whether a member's declared type refers to its owner's type parameters
 * (`Array<T>.slice(): T[]`, `Box<T>.value: T`): then the member's value
 * depends on the receiver's type arguments. So does a member the compiler
 * could not resolve.
 */
export function usesOwnerTypeParameters(
  checker: ts.TypeChecker,
  member: ts.Symbol | undefined,
): boolean {
  // A member with no symbol cannot be shown independent of the receiver.
  if (!member) return true;
  const declaration = member.valueDeclaration ?? member.declarations?.[0];
  const owner = declaration?.parent;
  if (
    !declaration ||
    !owner ||
    !(ts.isClassLike(owner) || ts.isInterfaceDeclaration(owner)) ||
    !owner.typeParameters?.length
  )
    return false;
  const parameters = new Set<ts.Symbol>();
  for (const parameter of owner.typeParameters) {
    const symbol = checker.getSymbolAtLocation(parameter.name);
    if (symbol) parameters.add(symbol);
  }
  let uses = false;
  const visit = (node: ts.Node): void => {
    if (uses) return;
    if (ts.isTypeReferenceNode(node) && ts.isIdentifier(node.typeName)) {
      const symbol = checker.getSymbolAtLocation(node.typeName);
      if (symbol && parameters.has(symbol)) uses = true;
    }
    // Not a body or an initialiser: the declared type only.
    if (ts.isBlock(node) || (ts.isExpression(node) && !ts.isTypeNode(node)))
      return;
    ts.forEachChild(node, visit);
  };
  const typed = declaration as ts.SignatureDeclaration & {
    type?: ts.TypeNode;
  };
  if (typed.type) visit(typed.type);
  for (const parameter of typed.parameters ?? [])
    if (parameter.type) visit(parameter.type);
  return uses;
}

export function causesOfSymbol(
  map: ReadonlyMap<ts.Symbol, ReadonlySet<string>>,
  symbol: ts.Symbol,
  step?: () => void,
): string[] {
  const causes: string[] = [];
  const append = (from: ts.Symbol) => {
    for (const cause of map.get(from) ?? []) {
      step?.();
      causes.push(cause);
    }
  };
  append(symbol);
  for (const declaration of symbol.declarations ?? []) {
    step?.();
    const declared = (declaration as { symbol?: ts.Symbol }).symbol;
    if (declared && declared !== symbol) append(declared);
  }
  return causes;
}
