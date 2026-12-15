// SPDX-License-Identifier: MIT
/**
 * The arms of a call, and whether a generic call's inferred type arguments
 * come from one arm (unreduced).
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { assignedResults } from "./receiver-arms-assigned.js";
import { isDeferredImportCallee } from "./import-syntax.js";
import {
  type Arm,
  type Arms,
  type Callable,
  declarationsOf,
  hasBody,
  addReads,
  collectReads,
  noteRead,
  signatureDeclaration,
  skipValue,
  type Walk,
} from "./receiver-arms-walk.js";

/** Array methods that return one of the array's elements. */
const ELEMENT_RESULTS = new Set(["find", "findLast", "at", "pop", "shift"]);

/** Array methods that return an array of (some of) its elements. */
const ARRAY_RESULTS = new Set([
  "filter",
  "slice",
  "sort",
  "reverse",
  "toSorted",
  "toReversed",
]);

export function callSteps(w: Walk) {
  const { checker, merge, fits, checking, step, enter, leaf, typeAt } = w;

  const assigned = assignedResults(w);
  const unreducedCache = new WeakMap<ts.Node, boolean>();
  const returnLists = new WeakMap<ts.Node, readonly ts.Expression[]>();
  const unreducedHeights = new WeakMap<ts.Node, number>();
  /** The reads of each cached unreduced answer's computation. */
  const unreducedReads = new WeakMap<ts.Node, Set<ts.SourceFile>>();

  /** A call's callee is one value and its type arguments are not reduced. */
  function callAccepted(call: ts.CallExpression | ts.NewExpression): boolean {
    const callee = w.arms(call.expression);
    if (!callee || callee.length > 1) return false;
    // A method of a generic result (`load(…).then(v => …)`) or of an array
    // whose elements have several producers: its callback's parameters
    // are typed from the reduced type argument (C-41 review 2).
    if (callee[0]?.generic) return false;
    if (ts.isPropertyAccessExpression(call.expression)) {
      const owners = w.arms(call.expression.expression);
      if (!owners) return false;
      if (owners.some((arm) => arm.generic)) return false;
      const elements = elementsOf(owners);
      if (elements === undefined) return false;
      if (elements.length > 1 && reducible(elements)) return false;
    }
    if (call.typeArguments?.length) return true;
    const declaration = signatureDeclaration(
      checker.getResolvedSignature(call),
    );
    if (!declaration || ts.isJSDocSignature(declaration)) return true;
    const generic =
      !!declaration.typeParameters?.length ||
      (ts.isConstructorDeclaration(declaration) &&
        !!declaration.parent.typeParameters?.length);
    return !generic || argumentsUnreduced(call, true);
  }

  /**
   * Whether the checker's union of these arms can have dropped one: subtype
   * reduction removes an arm assignable to another, so arms none of which is
   * assignable to another are all kept. (Assignability is wider than the
   * subtype relation the reduction uses, so this errs towards "reducible".)
   */
  function reducible(found: readonly Arm[]): boolean {
    for (const one of found)
      for (const other of found)
        if (one !== other && checker.isTypeAssignableTo(one.type, other.type))
          return true;
    return false;
  }

  /** No argument of a generic call is a reduced value (its type arguments). */
  function argumentsUnreduced(
    call: ts.CallExpression | ts.NewExpression,
    skipFunctions = false,
  ): boolean {
    // Inference unions what several arguments give one type parameter
    // (`either(a, b)`): their arms together must not be reducible.
    const together: Arms[] = [];
    for (const argument of call.arguments ?? []) {
      const value = skipValue(argument);
      const fn = ts.isFunctionExpression(value) || ts.isArrowFunction(value);
      if (skipFunctions && fn) continue;
      const inner = ts.isSpreadElement(value) ? value.expression : value;
      if (!unreduced(inner)) return false;
      if (fn) {
        if (!value.type) together.push(returned(value));
      } else if (ts.isSpreadElement(value)) {
        const spread = w.arms(inner);
        together.push(spread && elementsOf(spread));
      } else
        // Object literals too: `either({ r: one }, { r: two })` reduces to
        // one of them (C-41 review 4).
        together.push(
          ts.isObjectLiteralExpression(inner)
            ? w.arms(inner)
            : expandArrays(w.arms(inner)),
        );
    }
    const all = merge(together);
    return !!all && !reducible(all);
  }

  /** Whether the value of `expression` (and what a generic infers from it) is one arm. */
  function unreduced(expression: ts.Expression): boolean {
    noteRead(expression);
    const known = unreducedCache.get(expression);
    if (known !== undefined) {
      if (!fits(unreducedHeights.get(expression) ?? 1)) return false;
      addReads(unreducedReads.get(expression));
      return known;
    }
    if (checking.has(expression)) {
      w.cuts++;
      return false;
    }
    if (!step() || !enter()) return false;
    checking.add(expression);
    const before = w.cuts;
    const outer = w.reach;
    w.reach = w.depth;
    let height: number;
    let computed: { value: boolean; reads: Set<ts.SourceFile> };
    try {
      computed = collectReads(() => unreducedValue(expression));
    } finally {
      height = w.reach - w.depth + 1;
      w.depth--;
      if (outer > w.reach) w.reach = outer;
      checking.delete(expression);
    }
    const result = computed.value;
    if (result || w.cuts === before) {
      unreducedCache.set(expression, result);
      unreducedHeights.set(expression, height);
      unreducedReads.set(expression, computed.reads);
    }
    return result;
  }

  function unreducedValue(expression: ts.Expression): boolean {
    const value = skipValue(expression);
    if (ts.isObjectLiteralExpression(value))
      return value.properties.every((property) =>
        ts.isPropertyAssignment(property)
          ? unreduced(property.initializer)
          : ts.isSpreadAssignment(property)
            ? unreduced(property.expression)
            : ts.isShorthandPropertyAssignment(property)
              ? unreduced(property.name)
              : true,
      );
    if (ts.isArrayLiteralExpression(value)) {
      const elements = merge(
        value.elements.map((item) =>
          ts.isSpreadElement(item)
            ? w.element(
                w.arms(item.expression),
                undefined,
                item,
                item.expression,
              )
            : w.arms(item),
        ),
      );
      return !!elements && !reducible(elements);
    }
    if (ts.isFunctionExpression(value) || ts.isArrowFunction(value)) {
      if (value.type) return true;
      const out = returned(value);
      return !!out && !reducible(out);
    }
    // An array value counts by its elements (`head(list)`).
    const out = expandArrays(w.arms(value));
    return !!out && !reducible(out);
  }

  /** The element producers' arms of array arms; undefined if any is not one. */
  function elementsOf(owners: readonly Arm[]): Arms {
    if (!owners.some((arm) => arm.array || arm.items)) return [];
    return merge(
      owners.map((arm): Arms => {
        if (arm.items) return arm.items;
        if (arm.array) return w.element([arm], undefined, arm.array);
        return undefined;
      }),
    );
  }

  /** Arms with every array arm replaced by its elements' arms. */
  function expandArrays(found: Arms): Arms {
    if (!found) return undefined;
    return merge(
      found.map(
        (arm): Arms => (arm.array || arm.items ? elementsOf([arm]) : [arm]),
      ),
    );
  }

  /** The value returned by calling the body `fn`, as arms. */
  /** The expressions `fn` returns, or undefined for a generator. */
  function returnExpressions(
    fn: Callable,
  ): readonly ts.Expression[] | undefined {
    if (!fn.body) return undefined;
    if ("asteriskToken" in fn && fn.asteriskToken) return undefined;
    // The traversal reads `fn`'s own file only (cached by `fn` below).
    noteRead(fn);
    const known = returnLists.get(fn);
    if (known) return known;
    const outs: ts.Expression[] = [];
    if (ts.isBlock(fn.body)) {
      const visit = (node: ts.Node) => {
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
        if (ts.isReturnStatement(node)) {
          if (node.expression) outs.push(node.expression);
        } else ts.forEachChild(node, visit);
      };
      ts.forEachChild(fn.body, visit);
    } else outs.push(fn.body);
    returnLists.set(fn, outs);
    return outs;
  }

  function returned(fn: Callable): Arms {
    const outs = returnExpressions(fn);
    return outs && merge(outs.map(w.arms));
  }

  /**
   * For a call to a plain function with one `return` and an inferred
   * return type (`function f2() { return f1(); }`), that returned
   * expression: the call's value is its value.
   */
  function onlyReturn(node: ts.CallExpression): ts.Expression | undefined {
    if (!ts.isIdentifier(node.expression) || node.typeArguments)
      return undefined;
    let symbol = checker.getSymbolAtLocation(node.expression);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declarations = declarationsOf(symbol);
    const fn = declarations.length === 1 ? declarations[0]! : undefined;
    if (
      !fn ||
      !ts.isFunctionDeclaration(fn) ||
      fn.type ||
      fn.typeParameters?.length ||
      isAsync(fn)
    )
      return undefined;
    const outs = returnExpressions(fn);
    return outs?.length === 1 ? skipValue(outs[0]!) : undefined;
  }

  const isAsync = (fn: Callable) =>
    !!(ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Async);

  function call(start: ts.CallExpression): Arms {
    // A chain of such calls, followed without recursion: the checker infers
    // each return type from the next one's.
    let node = start;
    for (let steps = 0; ; steps++) {
      const next = steps < 100_000 ? onlyReturn(node) : undefined;
      if (!next) break;
      if (!ts.isCallExpression(next)) return w.arms(next);
      node = next;
    }
    if (node !== start) return w.arms(node);
    const callee = node.expression;
    // The compiler can answer the import's type but rejects the callee
    // as an ordinary callable. Keep this structural producer unknown.
    if (isDeferredImportCallee(callee)) return undefined;
    // A module's value.
    if (
      callee.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(callee) &&
        callee.text === "require" &&
        node.arguments.length === 1 &&
        ts.isStringLiteralLike(node.arguments[0]!))
    )
      return leaf(node);
    // A method of an array whose elements have several producers: an
    // element-returning method gives those producers, an array-returning one
    // an array of them, any other is not followed (C-41 review 2).
    if (ts.isPropertyAccessExpression(callee)) {
      const owners = w.arms(callee.expression);
      if (!owners) return undefined;
      const elements = elementsOf(owners);
      if (elements === undefined) return undefined;
      if (elements.length > 1 && reducible(elements)) {
        const method = callee.name.text;
        if (ELEMENT_RESULTS.has(method)) return elements;
        if (ARRAY_RESULTS.has(method))
          return [{ type: typeAt(node), items: elements }];
        return undefined;
      }
    }
    const callees = w.arms(callee);
    if (!callees) return undefined;
    if (callees.length > 1) {
      // Each arm must supply a written return. For an overloaded function,
      // the selected declaration has to identify that arm's own signature.
      return merge(
        callees.map((arm) => {
          const type = checker.getNonNullableType(arm.type);
          const signatures = type.getCallSignatures();
          let signature = signatures[0];
          if (signatures.length > 1) {
            if (arm.generic || type.isUnionOrIntersection()) return undefined;
            const selected = signatureDeclaration(
              checker.getResolvedSignature(node),
            );
            if (!selected || !ts.isFunctionDeclaration(selected))
              return undefined;
            const matches = signatures.filter(
              (one) => signatureDeclaration(one) === selected,
            );
            if (matches.length !== 1) return undefined;
            signature = matches[0];
          }
          const declaration = signatureDeclaration(signature);
          return signature &&
            declaration &&
            !ts.isJSDocSignature(declaration) &&
            declaration.type &&
            !declaration.typeParameters?.length
            ? [
                {
                  type: checker.getNonNullableType(signature.getReturnType()),
                },
              ]
            : undefined;
        }),
      );
    }
    const declaration = signatureDeclaration(
      checker.getResolvedSignature(node),
    );
    // A captured let can lose its type inside a hoisted helper. Recover
    // only direct method chains with a proven assignment and fresh result.
    if (
      !declaration &&
      ts.isPropertyAccessExpression(callee) &&
      typeAt(node) === checker.getAnyType()
    ) {
      const result = assigned(node);
      if (result) return result;
    }
    if (!declaration || ts.isJSDocSignature(declaration)) return leaf(node);
    const generic = !node.typeArguments && !!declaration.typeParameters?.length;
    // Through a generic container, or with type arguments the walk cannot
    // prove unreduced: the result keeps its declared type beside it.
    if (callees[0]?.generic || (generic && !argumentsUnreduced(node))) {
      if (declaration.type)
        return [
          {
            type: typeAt(node),
            generic: checker.getTypeFromTypeNode(declaration.type),
          },
        ];
      // An inferred return: its declared form is the signature's, if the
      // body's returns are not themselves a reduced union.
      if (!hasBody(declaration)) return undefined;
      const out = returned(declaration);
      if (!out || reducible(out)) return undefined;
      const signature = checker.getSignatureFromDeclaration(declaration);
      return signature
        ? [
            {
              type: typeAt(node),
              generic: checker.getReturnTypeOfSignature(signature),
            },
          ]
        : undefined;
    }
    if (declaration.type) return leaf(node);
    if (!hasBody(declaration)) return undefined;
    const out = returned(declaration);
    // A generic body's arms are uninstantiated (also a method of an
    // instantiated generic class: its signature is not the declared one)
    // and an async body's are a promise's: unreduced, the call's own type.
    const signature = checker.getResolvedSignature(node);
    if (
      generic ||
      isAsync(declaration) ||
      signature !== checker.getSignatureFromDeclaration(declaration)
    )
      return out && !reducible(out) ? leaf(node) : undefined;
    return out;
  }

  return {
    call,
    argumentsUnreduced,
    returned,
    returnExpressions,
    callAccepted,
    reducible,
  };
}
