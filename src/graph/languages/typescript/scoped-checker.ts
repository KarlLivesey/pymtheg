// SPDX-License-Identifier: MIT
import ts from "typescript";
import { mergedOverloads } from "./merged-overloads.js";
import { surfaceTesting } from "./scoped-readers.js";

/** Nodes the checker surface reads per program before it gives up (counted). */
export const SURFACE_STEPS = 200_000;

/**
 * The checker surface of `fileName` in `program`: the printed inferred type
 * of every declaration outside function bodies without a written type (the
 * return type of each signature, the type of each variable, property,
 * parameter, binding and object member), in source order. Undefined when the file is a script (its declarations are
 * global), when the checker exhausts its stack, or past SURFACE_STEPS.
 */
export function checkerSurface(
  program: ts.Program,
  checker: ts.TypeChecker,
  fileName: string,
  steps = SURFACE_STEPS,
): string | undefined {
  const source = program.getSourceFile(fileName);
  if (!source || !checker.getSymbolAtLocation(source)) return undefined;
  const flags =
    ts.TypeFormatFlags.NoTruncation |
    ts.TypeFormatFlags.UseFullyQualifiedType |
    ts.TypeFormatFlags.UseStructuralFallback;
  const out: string[] = [];
  let left = steps;
  const step = () => {
    if (--left < 0) throw new SurfaceLimit();
  };
  /** Where a declaration is, or a refusal when a body of this file holds it. */
  const where = (declaration: ts.Node): string => {
    if (declaration.getSourceFile() !== source)
      return `${declaration.getSourceFile().fileName}@${declaration.pos}`;
    // A named declaration inside a function body (a local class, interface,
    // enum, type alias or function): its printed name can stand for
    // different declarations, and its members are not compared (C-38
    // review). An anonymous one (an object or type literal, a function or
    // arrow expression, their members) is described here by its place, and
    // `reach` compares its members and signatures.
    if (inBody(declaration) && !structural(declaration))
      throw new SurfaceLimit();
    return `here:${placeOf(declaration)}`;
  };
  const seen = new Set<ts.Type>();
  /**
   * The declarations a type reaches: its symbol and alias, type arguments,
   * union and intersection members, signatures, base types, and for a type
   * this file declares or an anonymous type, its properties.
   */
  const reach = (type: ts.Type, into: string[]): void => {
    if (seen.has(type)) return;
    seen.add(type);
    step();
    const symbols = [type.aliasSymbol, type.getSymbol()].filter(
      (symbol): symbol is ts.Symbol => !!symbol,
    );
    for (const symbol of symbols)
      for (const declaration of symbol.declarations ?? [])
        into.push(where(declaration));
    for (const argument of type.aliasTypeArguments ?? []) reach(argument, into);
    if (type.isUnionOrIntersection())
      for (const part of type.types) reach(part, into);
    if (!(type.flags & ts.TypeFlags.Object)) return;
    const object = type as ts.ObjectType;
    if (object.objectFlags & ts.ObjectFlags.Reference)
      for (const argument of checker.getTypeArguments(type as ts.TypeReference))
        reach(argument, into);
    for (const kind of [ts.SignatureKind.Call, ts.SignatureKind.Construct])
      for (const signature of checker.getSignaturesOfType(type, kind)) {
        step();
        if (signature.declaration) into.push(where(signature.declaration));
        for (const parameter of signature.parameters)
          reach(checker.getTypeOfSymbol(parameter), into);
        if (signature.thisParameter)
          reach(checker.getTypeOfSymbol(signature.thisParameter), into);
        reach(checker.getReturnTypeOfSignature(signature), into);
        // An inferred type predicate (`x is A`, TypeScript 5.5) narrows the
        // caller's argument; its type is not part of the return type.
        const predicate = checker.getTypePredicateOfSignature(signature);
        if (predicate) {
          into.push(
            `predicate:${predicate.kind}:${predicate.parameterIndex ?? ""}`,
          );
          if (predicate.type) reach(predicate.type, into);
        }
      }
    const declaredHere = symbols.some((symbol) =>
      symbol.declarations?.some((d) => d.getSourceFile() === source),
    );
    if (!declaredHere && symbols.length) return;
    if (object.objectFlags & (ts.ObjectFlags.Class | ts.ObjectFlags.Interface))
      for (const base of checker.getBaseTypes(type as ts.InterfaceType) ?? [])
        reach(base, into);
    for (const property of checker.getPropertiesOfType(type)) {
      step();
      for (const declaration of property.declarations ?? [])
        into.push(where(declaration));
      reach(checker.getTypeOfSymbol(property), into);
    }
    // Index signatures: `{ [k: string]: Local }` reaches `Local`.
    for (const info of checker.getIndexInfosOfType(type)) {
      step();
      if (info.declaration) into.push(where(info.declaration));
      reach(info.keyType, into);
      reach(info.type, into);
    }
  };
  /** A type as printed, with the declarations it reaches. */
  const describe = (type: ts.Type): string => {
    const printed = checker.typeToString(type, undefined, flags);
    // With NoTruncation the printer elides only a cycle, a type already
    // printed further out (as `any`; reach() still walks it), or past a
    // million characters, where the text is also cut and ends in `...`.
    // That last is not a proof of anything. A `...` inside the text is a
    // rest parameter, a spread binding or a variadic tuple.
    // The printer stops expanding once its own length estimate passes a
    // million characters; the text can then be shorter than that and need
    // not end in `...`. Half that is far above any measured type.
    if (printed.length >= 500_000 || printed.endsWith("..."))
      throw new SurfaceLimit();
    const reached: string[] = [];
    reach(type, reached);
    return `${printed} {${reached.join(" ")}}`;
  };
  /**
   * What a signature tells callers beyond its parameters' written types: its
   * return type, its type predicate (inferred for a function returning a
   * boolean, TypeScript 5.5: `x is A`, with the narrowed type and what it
   * reaches) and its `this` type.
   */
  const signatureFacts = (signature: ts.Signature): string => {
    const parts = [describe(checker.getReturnTypeOfSignature(signature))];
    const predicate = checker.getTypePredicateOfSignature(signature);
    if (predicate)
      parts.push(
        `predicate ${predicate.kind} ${predicate.parameterIndex ?? ""} ${predicate.parameterName ?? ""} ${predicate.type ? describe(predicate.type) : ""}`,
      );
    if (signature.thisParameter)
      parts.push(
        `this ${describe(checker.getTypeOfSymbol(signature.thisParameter))}`,
      );
    return parts.join(" ");
  };
  // A type can be the same and rest on an overload chosen by an order nobody
  // wrote: members of it are then no definite targets.
  const unordered = mergedOverloads(checker);
  const order = (node: ts.Node) => (unordered(node) ? " unordered" : "");
  const visit = (node: ts.Node): void => {
    if (--left < 0) throw new SurfaceLimit();
    if (ts.isFunctionLike(node)) {
      const signature = checker.getSignatureFromDeclaration(node);
      if (signature && !annotated(node))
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
   * change it.
   */
  const implicitReturns = (node: ts.Node): void => {
    step();
    if (ts.isFunctionLike(node) && (node as { body?: ts.Node }).body)
      out.push(
        `implicit-return ${placeOf(node)} ${!!(node.flags & ts.NodeFlags.HasImplicitReturn)}`,
      );
    ts.forEachChild(node, implicitReturns);
  };
  /** The types of members that bodies declare (JavaScript). */
  const members = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && (node as { body?: ts.Node }).body) {
      for (const member of declaredFromBody((node as { body?: ts.Node }).body!)) {
        step();
        const { symbol } = member as unknown as { symbol: ts.Symbol };
        out.push(`member ${symbol.name} ${describe(checker.getTypeOfSymbol(symbol))}`);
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
    if (error instanceof SurfaceLimit || error instanceof RangeError)
      return undefined;
    throw error;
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
  for (let at: ts.Node | undefined = node; at && !ts.isSourceFile(at); ) {
    const parent: ts.Node | undefined = at.parent;
    const name = (at as ts.NamedDeclaration).name;
    const kind = ts.SyntaxKind[at.kind];
    if (
      name &&
      (ts.isIdentifier(name) ||
        ts.isPrivateIdentifier(name) ||
        ts.isStringLiteralLike(name) ||
        ts.isNumericLiteral(name))
    )
      parts.push(`${kind}:${name.text}`);
    else {
      let index = 0;
      if (parent) {
        let seen = 0;
        const target = at;
        ts.forEachChild(parent, (child) => {
          if (child === target) index = seen;
          if (child.kind === target.kind) seen++;
        });
      }
      parts.push(`${kind}#${index}`);
    }
    at = parent;
  }
  return parts.reverse().join("/");
}

/**
 * An anonymous declaration, which `reach` compares by its members and
 * signatures: an object or type literal and their members, a function or
 * arrow expression, a parameter of one.
 */
function structural(node: ts.Node): boolean {
  const parent = node.parent;
  return (
    ts.isObjectLiteralExpression(node) ||
    ts.isTypeLiteralNode(node) ||
    ts.isFunctionExpression(node) ||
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
