// SPDX-License-Identifier: MIT
import ts from "typescript";
import { mergedOverloads } from "./merged-overloads.js";
import { statistics } from "./module-claims.js";
import { implementsOverloads } from "./scoped-contained.js";
import { surfaceTesting } from "./scoped-readers.js";
import { typeIdentities, Undescribed } from "./type-identity.js";

/** Nodes the checker surface reads per program before it gives up (counted). */
export const SURFACE_STEPS = 200_000;

/**
 * The checker surface of `fileName` in `program`: what the inferred type is
 * (type-identity.ts) of every declaration outside function bodies without a written type (the
 * return type of each signature, the type of each variable, property,
 * parameter, binding and object member), in source order. Undefined when the
 * file is a script (its declarations are global), when the checker exhausts
 * its stack, past SURFACE_STEPS or `instantiations` (which the compiler
 * counts itself), or where a type is not wholly described: the
 * surface is then taken for another one.
 */
export function checkerSurface(
  program: ts.Program,
  checker: ts.TypeChecker,
  fileName: string,
  instantiations = Infinity,
): string | undefined {
  const source = program.getSourceFile(fileName);
  // The checker names the symbol of an ES module alone, the binder that of a
  // CommonJS one too.
  if (!source || !(source as { symbol?: ts.Symbol }).symbol) return undefined;
  const out: string[] = [];
  // The compiler's own count of the types it made by putting arguments in.
  const { getInstantiationCount: made } = checker as unknown as {
    getInstantiationCount: () => number;
  };
  const madeBefore = made();
  let left = SURFACE_STEPS;
  const step = () => {
    if (--left < 0 || made() - madeBefore > instantiations)
      throw new SurfaceLimit();
  };
  /** Where a declaration is, or a refusal when a body of this file holds it. */
  const where = (declaration: ts.Node): string => {
    if (declaration.getSourceFile() !== source)
      return `${declaration.getSourceFile().fileName}@${declaration.kind}:${declaration.pos}-${declaration.end}`;
    // A class, interface, enum or type alias inside a function body: its
    // name can stand for different declarations, and its members are not
    // compared (C-38 review). Any other one (an object or type literal, a
    // function, their members) is described here by its place, with all it
    // holds (type-identity.ts).
    if (!inBody(declaration)) return `here:${placeOf(declaration)}`;
    if (!structural(declaration)) throw new SurfaceLimit();
    return `here:${placeOf(declaration)} ${writtenAs(declaration, step)}`;
  };
  const { describe, signature: signatureFacts } = typeIdentities(
    checker,
    where,
    (declaration) => declaration.getSourceFile() === source,
    step,
  );
  // A type can be the same and rest on an overload chosen by an order nobody
  // wrote: members of it are then no definite targets.
  const { unordered } = mergedOverloads(checker);
  const order = (node: ts.Node) => (unordered(node) ? " unordered" : "");
  const visit = (node: ts.Node): void => {
    step();
    if (ts.isFunctionLike(node)) {
      const signature = checker.getSignatureFromDeclaration(node);
      if (signature && !annotated(node) && !implementsOverloads(node))
        out.push(
          `${ts.SyntaxKind[node.kind]} ${signatureFacts(signature)}${order(node)}`,
        );
      // Its parameters and type parameters, not its body.
      for (const parameter of node.parameters) visit(parameter);
      return;
    }
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isPropertyDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node)) &&
      node.name &&
      !annotated(node)
    )
      out.push(
        `${ts.SyntaxKind[node.kind]} ${describe(checker.getTypeAtLocation(node.name))}${order(node)}`,
      );
    ts.forEachChild(node, visit);
  };
  /**
   * Whether each function's end is reachable, as the binder decides it
   * (`HasImplicitReturn`): object-producers.ts reads it from every file of
   * the program (`returned`: an implicit return contributes `undefined`),
   * and an edit inside a body (a trailing `throw` replaced by a call) can
   * change it. Not of the functions inside a body: a line before one moves
   * it, and every file whose lookups can read one is extracted again with an
   * edit inside a body (`walkers` in analysis-scoped.ts).
   */
  const implicitReturns = (node: ts.Node): void => {
    step();
    const body = ts.isFunctionLike(node) && (node as { body?: ts.Node }).body;
    if (body)
      out.push(
        `implicit-return ${placeOf(node)} ${!!(node.flags & ts.NodeFlags.HasImplicitReturn)}`,
      );
    ts.forEachChild(node, (child) => {
      if (child !== body) implicitReturns(child);
    });
  };
  /** The types of members that bodies declare (JavaScript). */
  const members = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && (node as { body?: ts.Node }).body) {
      for (const member of declaredFromBody(
        (node as { body?: ts.Node }).body!,
      )) {
        step();
        const { symbol } = member as unknown as { symbol: ts.Symbol };
        // `this[key] = …`: the binder knows no name, the type of the key does.
        const key =
          ts.isBinaryExpression(member) &&
          ts.isElementAccessExpression(member.left)
            ? describe(
                checker.getTypeAtLocation(member.left.argumentExpression),
              )
            : "";
        out.push(
          `member ${symbol.name} ${key} ${describe(checker.getTypeOfSymbol(symbol))}`,
        );
      }
      return;
    }
    ts.forEachChild(node, members);
  };
  try {
    visit(source);
    if (source.flags & ts.NodeFlags.JavaScriptFile) members(source);
    if (!surfaceTesting.omit.has("implicit-return")) implicitReturns(source);
  } catch (error) {
    if (
      error instanceof SurfaceLimit ||
      error instanceof Undescribed ||
      error instanceof RangeError
    )
      return undefined;
    throw error;
  } finally {
    statistics.surfaceSteps += SURFACE_STEPS - left;
    statistics.surfaceInstantiations += made() - madeBefore;
  }
  return out.join("\n");
}

class SurfaceLimit extends Error {}

/** What a body declares for itself, by writing it. */
const OWN_DECLARATIONS = new Set([
  ts.SyntaxKind.Parameter,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.BindingElement,
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.FunctionExpression,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.ClassDeclaration,
  ts.SyntaxKind.ClassExpression,
  ts.SyntaxKind.Constructor,
  ts.SyntaxKind.PropertyDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.SetAccessor,
  ts.SyntaxKind.ObjectLiteralExpression,
  ts.SyntaxKind.PropertyAssignment,
  ts.SyntaxKind.ShorthandPropertyAssignment,
  ts.SyntaxKind.JsxAttributes,
  ts.SyntaxKind.JsxAttribute,
]);
/**
 * The nodes in a function's body that the binder made declarations though
 * nothing is declared there in writing, as it does in JavaScript: `this.x =`,
 * `exports.x =`, `F.x =`, `Object.defineProperty(F, "x", …)`. A node of any
 * other kind that has a symbol is one of them, so what a later compiler
 * declares in a new way is not missed.
 */
export function declaredFromBody(body: ts.Node): ts.Node[] {
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    const { symbol } = node as { symbol?: ts.Symbol };
    if (
      symbol &&
      (!OWN_DECLARATIONS.has(node.kind) ||
        // `module.exports = { a, b }` exports each name.
        (ts.isShorthandPropertyAssignment(node) &&
          symbol.flags & ts.SymbolFlags.Alias))
    )
      found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/**
 * A declaration's place in its file without positions: its named ancestors,
 * and for unnamed ones the kind and the index among siblings of that kind.
 */
function placeOf(node: ts.Node): string {
  const parts: string[] = [];
  for (let at = node; at.parent; at = at.parent)
    parts.push(labelsIn(at.parent).get(at) ?? `${ts.SyntaxKind[at.kind]}?`);
  return parts.reverse().join("/");
}
const written = new WeakMap<ts.Node, string>();
/**
 * A declaration inside a body as it is written, token by token: a modifier or
 * a mark that its type does not show is then seen too, and a comment is not.
 * Without the bodies of functions, and without the values of properties, whose
 * types are described.
 */
function writtenAs(declaration: ts.Node, step: () => void): string {
  const known = written.get(declaration);
  if (known !== undefined) return known;
  const source = declaration.getSourceFile();
  const tokens: string[] = [];
  const visit = (node: ts.Node): void => {
    step();
    // In a JavaScript file a JSDoc comment can give a type.
    if (ts.isJSDoc(node) && !(node.flags & ts.NodeFlags.JavaScriptFile)) return;
    const children = node.getChildren(source);
    if (!children.length) return void tokens.push(node.getText(source));
    const left = leftOut(node);
    for (const child of children) if (child !== left) visit(child);
  };
  visit(declaration);
  const text = JSON.stringify(tokens.join(" "));
  written.set(declaration, text);
  return text;
}
function leftOut(node: ts.Node): ts.Node | undefined {
  if (ts.isFunctionLike(node)) return (node as { body?: ts.Node }).body;
  if (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node))
    return node.initializer;
  return expando(node) ? (node as ts.BinaryExpression).right : undefined;
}
const labels = new WeakMap<ts.Node, ReadonlyMap<ts.Node, string>>();
/** The children of a node by kind and name, those alike by their order. A
 * statement that declares a member (`this.x = …`) has the member's name: one
 * added above it does not move it. */
function labelsIn(parent: ts.Node): ReadonlyMap<ts.Node, string> {
  const known = labels.get(parent);
  if (known) return known;
  const found = new Map<ts.Node, string>();
  const alike = new Map<string, number>();
  ts.forEachChild(parent, (child) => {
    const { name } = child as ts.NamedDeclaration;
    const written =
      name &&
      (ts.isIdentifier(name) ||
        ts.isPrivateIdentifier(name) ||
        ts.isStringLiteralLike(name) ||
        ts.isNumericLiteral(name))
        ? name.text
        : ts.isExpressionStatement(child) && expando(child.expression)
          ? (child.expression as ts.BinaryExpression).left.getText()
          : undefined;
    const label = `${ts.SyntaxKind[child.kind]}${written === undefined ? "" : `:${JSON.stringify(written)}`}`;
    const order = alike.get(label) ?? 0;
    alike.set(label, order + 1);
    found.set(child, `${label}#${order}`);
  });
  labels.set(parent, found);
  return found;
}

/**
 * A declaration whose type is compared by its members and signatures: an
 * object or type literal and their members, a function, a parameter of one.
 */
function structural(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isObjectLiteralExpression(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    // JavaScript's `const all = {}`: the variable stands for the object.
    ts.isVariableDeclaration(node) ||
    ts.isArrowFunction(node) ||
    ((ts.isPropertyAssignment(node) ||
      ts.isShorthandPropertyAssignment(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
      ts.isObjectLiteralExpression(parent)) ||
    // Anonymous types written in a body (`x as T & { clear: () => void }`).
    ts.isFunctionTypeNode(node) ||
    ts.isConstructorTypeNode(node) ||
    ts.isMappedTypeNode(node) ||
    ((ts.isPropertySignature(node) ||
      ts.isMethodSignature(node) ||
      ts.isCallSignatureDeclaration(node) ||
      ts.isConstructSignatureDeclaration(node) ||
      ts.isIndexSignatureDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node)) &&
      ts.isTypeLiteralNode(parent)) ||
    // A parameter or type parameter of an anonymous signature.
    ((ts.isParameter(node) || ts.isTypeParameterDeclaration(node)) &&
      structural(parent)) ||
    // An expando member (`run.flush = () => {}`, excalidraw's `debounce`): a
    // property of the function's anonymous type, compared as one.
    expando(node) ||
    ((ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node)) &&
      expando(parent) &&
      (parent as ts.BinaryExpression).left === node)
  );
}

/** Whether `node` is an assignment `x.name = value` (an expando's declaration). */
function expando(node: ts.Node): boolean {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
    (ts.isPropertyAccessExpression(node.left) ||
      ts.isElementAccessExpression(node.left))
  );
}

/** Whether a node is inside the body of a function (a block or an expression). */
function inBody(node: ts.Node): boolean {
  return !!ts.findAncestor(
    node.parent,
    (at) =>
      !!at.parent &&
      ts.isFunctionLike(at.parent) &&
      (at.parent as { body?: ts.Node }).body === at,
  );
}

/**
 * Whether a declaration's type is written out (a type annotation, or a
 * JSDoc type in a JavaScript file): its tokens are then in the syntactic
 * surface, and only an inferred type needs the checker.
 */
function annotated(node: ts.Node): boolean {
  if ((node as { type?: ts.Node }).type) return true;
  if (ts.isFunctionLike(node)) return !!ts.getJSDocReturnType(node);
  return !!ts.getJSDocType(node);
}
