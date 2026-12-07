// SPDX-License-Identifier: MIT
/**
 * The arms of an array element: an array literal's elements, the values
 * written into it later, or the checker's element type.
 *
 * Part of the receiver walk (receiver-arms.ts); steps in other files are
 * called through `w`.
 */
import ts from "typescript";
import { identifiersNamed } from "./identifier-index.js";
import {
  type Arms,
  ELEMENT_CALLBACKS,
  NO_ARMS,
  noteRead,
  readsUnder,
  type Walk,
} from "./receiver-arms-walk.js";

/** Array methods that perform no direct writes. */
const READ_ONLY_ARRAY = new Set([
  "at",
  "concat",
  "entries",
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flat",
  "flatMap",
  "forEach",
  "includes",
  "indexOf",
  "join",
  "keys",
  "lastIndexOf",
  "map",
  "reduce",
  "reduceRight",
  "slice",
  "some",
  "toLocaleString",
  "toReversed",
  "toSorted",
  "toSpliced",
  "toString",
  "values",
  "with",
]);

/** Array methods that change the array's order or length, adding nothing. */
const REORDERING_ARRAY = new Set([
  "copyWithin",
  "pop",
  "reverse",
  "shift",
  "sort",
]);

export function arraySteps(w: Walk) {
  const { checker, isWrite, merge, arraysActive, enter, leaf } = w;

  const mutationCache = new WeakMap<
    ts.Node,
    { values: ts.Expression[]; reordered: boolean } | null
  >();
  /** The files each cached answer read (receiver-arms-walk.ts readsUnder). */
  const mutationReads = new WeakMap<object, Set<ts.SourceFile>>();

  /**
   * What happens to an array literal after it is created, in its file
   * (C-41 review 4, deny by default): the values written into it
   * (`push`, `unshift`, `splice`, `fill`, an element assignment) and
   * whether its order may change (any mutating method), so that an element
   * cannot be chosen by its literal index. Undefined when any use of it is
   * not one the walk accounts for: passed to a function, aliased, returned,
   * stored, an unknown method, a compound element write.
   */
  function arrayMutations(
    node: ts.ArrayLiteralExpression,
  ): { values: ts.Expression[]; reordered: boolean } | undefined {
    return readsUnder(mutationReads, node, () => {
      noteRead(node);
      return mutationsRun(node);
    });
  }
  function mutationsRun(
    node: ts.ArrayLiteralExpression,
  ): { values: ts.Expression[]; reordered: boolean } | undefined {
    const known = mutationCache.get(node);
    if (known !== undefined) return known ?? undefined;
    let at: ts.Node = node;
    while (
      ts.isParenthesizedExpression(at.parent) ||
      ts.isSatisfiesExpression(at.parent) ||
      ts.isNonNullExpression(at.parent) ||
      (ts.isAsExpression(at.parent) && ts.isConstTypeReference(at.parent.type))
    )
      at = at.parent;
    const holder = at.parent;
    const done = (
      result: { values: ts.Expression[]; reordered: boolean } | undefined,
    ) => {
      mutationCache.set(node, result ?? null);
      return result;
    };
    if (
      !ts.isVariableDeclaration(holder) ||
      holder.initializer !== at ||
      !ts.isIdentifier(holder.name)
    )
      // Used in place: nothing else can reach it.
      return done(inPlace(at) ? { values: [], reordered: false } : undefined);
    if (!(holder.parent.flags & ts.NodeFlags.Const)) return done(undefined);
    const own = checker.getSymbolAtLocation(holder.name);
    const values: ts.Expression[] = [];
    let reordered = false;
    let unknown = false;
    // The uses of its name, in file order (identifier-index.ts).
    for (const child of identifiersNamed(holder.getSourceFile(), [
      holder.name.text,
    ])) {
      if (unknown) break;
      if (child !== holder.name && checker.getSymbolAtLocation(child) === own) {
        const use = arrayUse(child);
        if (!use) unknown = true;
        else {
          values.push(...use.values);
          if (use.reorders) reordered = true;
        }
      }
    }
    return done(
      unknown
        ? undefined
        : { values, reordered: reordered || values.length > 0 },
    );
  }

  /** Whether an unbound array literal is used where nothing else can reach it. */
  function inPlace(at: ts.Node): boolean {
    const parent = at.parent;
    return (
      (ts.isElementAccessExpression(parent) &&
        parent.expression === at &&
        !isWrite(parent)) ||
      (ts.isPropertyAccessExpression(parent) &&
        parent.expression === at &&
        (parent.name.text === "length" ||
          (ts.isCallExpression(parent.parent) &&
            parent.parent.expression === parent &&
            readOnlyArrayCall(parent.name.text, parent.parent)))) ||
      (ts.isForOfStatement(parent) && parent.expression === at) ||
      ts.isSpreadElement(parent)
    );
  }

  /** Iterators pass the original array to their callback. */
  function readOnlyArrayCall(method: string, call: ts.CallExpression): boolean {
    if (!READ_ONLY_ARRAY.has(method)) return false;
    const visible = ELEMENT_CALLBACKS.has(method)
      ? 2
      : method === "reduce" || method === "reduceRight"
        ? 3
        : undefined;
    if (visible === undefined) return true;
    const callback = call.arguments[0] && w.skipParentheses(call.arguments[0]);
    if (
      !callback ||
      !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) ||
      callback.parameters.length > visible ||
      callback.parameters.some((param) => param.dotDotDotToken)
    )
      return false;
    // A function can read the array through arguments without naming a
    // parameter. Arrows have no arguments object of their own.
    const exposesArguments = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) &&
        (node.text === "arguments" || node.text === "eval")) ||
      (ts.forEachChild(node, (child) => exposesArguments(child) || undefined) ??
        false);
    return ts.isArrowFunction(callback) || !exposesArguments(callback);
  }

  /**
   * One use of an array's name: what it writes and whether it reorders, or
   * undefined when the walk does not account for it.
   */
  function arrayUse(
    child: ts.Identifier,
  ): { values: readonly ts.Expression[]; reorders: boolean } | undefined {
    const parent = child.parent;
    const none = { values: [], reorders: false };
    if (ts.isPropertyAccessExpression(parent) && parent.expression === child) {
      const method = parent.name.text;
      const call = parent.parent;
      if (!ts.isCallExpression(call) || call.expression !== parent)
        return method === "length" && !isWrite(parent) ? none : undefined;
      if (readOnlyArrayCall(method, call)) return none;
      const added =
        method === "push" || method === "unshift"
          ? call.arguments
          : method === "splice"
            ? call.arguments.slice(2)
            : method === "fill"
              ? call.arguments.slice(0, 1)
              : REORDERING_ARRAY.has(method)
                ? []
                : undefined;
      if (!added || added.some(ts.isSpreadElement)) return undefined;
      return { values: added, reorders: true };
    }
    if (ts.isElementAccessExpression(parent) && parent.expression === child) {
      if (!isWrite(parent)) return none;
      const assignment = parent.parent;
      return ts.isBinaryExpression(assignment) &&
        assignment.left === parent &&
        assignment.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? { values: [assignment.right], reorders: true }
        : undefined;
    }
    // Read whole: iterated, spread, destructured from.
    if (ts.isForOfStatement(parent) && parent.expression === child) return none;
    if (ts.isSpreadElement(parent)) return none;
    if (
      ts.isVariableDeclaration(parent) &&
      parent.initializer === child &&
      ts.isArrayBindingPattern(parent.name)
    )
      return none;
    return undefined;
  }

  /** An element of the array literal `array` (see element). */
  function arrayElement(
    array: ts.ArrayLiteralExpression,
    index: number | undefined,
  ): Arms {
    const mutations = arrayMutations(array);
    if (!mutations) return undefined;
    const added = mutations.values;
    if (mutations.reordered)
      return merge([
        ...array.elements.map((item) =>
          ts.isSpreadElement(item)
            ? element(w.arms(item.expression), undefined, item, item.expression)
            : ts.isOmittedExpression(item)
              ? NO_ARMS
              : w.arms(item),
        ),
        ...added.map(w.arms),
      ]);
    if (
      index !== undefined &&
      index < array.elements.length &&
      !array.elements.slice(0, index + 1).some(ts.isSpreadElement)
    ) {
      const item = array.elements[index]!;
      return ts.isOmittedExpression(item) ? NO_ARMS : w.arms(item);
    }
    return merge(
      array.elements.map((item) =>
        ts.isSpreadElement(item)
          ? element(w.arms(item.expression), undefined, item, item.expression)
          : ts.isOmittedExpression(item)
            ? NO_ARMS
            : w.arms(item),
      ),
    );
  }

  function element(
    owners: Arms,
    index: number | undefined,
    at: ts.Node,
    owner?: ts.Expression,
  ): Arms {
    if (!owners) return undefined;
    if (!owners.length) return NO_ARMS;
    const checked = w.agrees(owners, owner);
    return merge(
      owners.map((arm): Arms => {
        if (arm.generic) return undefined;
        if (arm.items) return merge([arm.items]);
        const array = arm.array;
        if (array) {
          // Guarded as the walk's other steps (`list = [...list, two]`
          // returns to the same literal through its spread).
          if (arraysActive.has(array)) {
            w.cuts++;
            return undefined;
          }
          if (!enter()) return undefined;
          arraysActive.add(array);
          try {
            return arrayElement(array, index);
          } finally {
            w.depth--;
            arraysActive.delete(array);
          }
        }
        // A written array, tuple or iterable: the checker's element type.
        if (checked) return leaf(at);
        const type = arm.type;
        const tupleMember =
          index !== undefined
            ? checker.getPropertyOfType(type, String(index))
            : undefined;
        const elementType = tupleMember
          ? checker.getTypeOfSymbol(tupleMember)
          : checker.isArrayLikeType(type)
            ? checker.getIndexTypeOfType(type, ts.IndexKind.Number)
            : undefined;
        return elementType
          ? [{ type: checker.getNonNullableType(elementType) }]
          : undefined;
      }),
    );
  }

  return { element };
}
