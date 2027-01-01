// SPDX-License-Identifier: MIT
import { valueAssigned, wrapped } from "./written-to.js";
import ts from "typescript";
import {
  closeRead,
  cutReads,
  noteCut,
  noteDepth,
  noteDepthCut,
  noteExamined,
  noteRead,
  openRead,
  rememberedRead,
} from "./object-producers-cuts.js";
import {
  reachedBy,
  type TargetReads,
  type WriteTargets,
  writeTargets,
} from "./object-producers-writes.js";
import {
  noteFile,
  noteNamed,
  noteReturns,
  noteWritten,
} from "./looked-bodies.js";
import { unwrap } from "./symbols.js";

type Callable =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration;
const SHORT_CIRCUIT = Symbol("optional chain short circuit");
type AsyncResult = { readonly kind: "promise"; readonly values: Values };
type Producer =
  | ts.ObjectLiteralExpression
  | Callable
  | ts.SourceFile
  | AsyncResult
  | null
  | undefined
  | typeof SHORT_CIRCUIT;
type Values = readonly Producer[];
type ReturnValues = readonly (ts.Expression | undefined)[];

const isAsyncResult = (value: Producer): value is AsyncResult =>
  typeof value === "object" && value?.kind === "promise";

const isCallable = (node: ts.Node): node is Callable =>
  ts.isFunctionDeclaration(node) ||
  ts.isFunctionExpression(node) ||
  ts.isArrowFunction(node) ||
  ts.isMethodDeclaration(node);

export function staticName(node: ts.Node): string | undefined {
  if (ts.isComputedPropertyName(node)) return literalKey(node.expression);
  return ts.isIdentifier(node) ||
    ts.isStringLiteralLike(node) ||
    ts.isNumericLiteral(node)
    ? node.text
    : undefined;
}

const literalKey = (node: ts.Expression): string | undefined =>
  ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
    ? node.text
    : undefined;

function ownMember(
  object: ts.ObjectLiteralExpression,
  name: string,
):
  | Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>
  | null
  | undefined {
  let customPrototype = false;
  for (let index = object.properties.length - 1; index >= 0; index--) {
    const property = object.properties[index]!;
    if (ts.isSpreadAssignment(property)) return undefined;
    const key = staticName(property.name);
    if (key === undefined) return undefined;
    if (
      key === "__proto__" &&
      ts.isPropertyAssignment(property) &&
      !ts.isComputedPropertyName(property.name)
    ) {
      customPrototype = true;
      continue;
    }
    if (key === name) return property;
  }
  // A missing own key supplies undefined only for a plain property's lookup.
  return customPrototype || Object.hasOwn(Object.prototype, name)
    ? undefined
    : null;
}

/** The values a function's body can end with: undefined where it says none. */
export function returnedBy(body: ts.Block): ReturnValues {
  const values: (ts.Expression | undefined)[] = [];
  // The pinned compiler's binder marks a reachable end of the body,
  // including for async functions and with strictNullChecks disabled.
  if (body.parent.flags & ts.NodeFlags.HasImplicitReturn)
    values.push(undefined);
  const visit = (node: ts.Node) => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node)) values.push(node.expression);
    else ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return values;
}

const MAX_PRODUCERS = 32;
const MAX_DEPTH = 32;

/**
 * Lookups made, and lookups cut short by the depth limit or a cycle (C-38).
 * A cut lookup's answer can depend on what an earlier lookup cached, and a
 * file's lookups fill the memo other files' lookups read: a scoped
 * re-index is used only for an edited file that makes none.
 */
export const producerStatistics = { cuts: 0, lookups: 0, stopped: 0 };

/**
 * The reads one lookup may make. A read cut by the depth limit or a cycle is
 * read again on every later visit, so on a large minified file one lookup
 * can re-read the same cut subtrees millions of times (swc's checked-in
 * bundles). Past this count the lookup stops: its link is unresolved with
 * `analysis-budget`. A fixed count, so the outcome never depends on the
 * machine. The largest finished lookup measured is 638,618 reads (this
 * repository's tests); a runaway lookup on swc's `three.js` passes 100
 * million.
 */
export const MAX_LOOKUP_READS = 10_000_000;
/** A lookup stopped by MAX_LOOKUP_READS. */
export const LOOKUP_BUDGET = Symbol("object producer lookup budget");
/** Thrown (one shared object) to unwind a lookup that met its budget. */
const budgetStop = new Error("object producer lookup budget");

interface PropertyWrite {
  receivers: readonly ts.Expression[];
  key: string | undefined;
  /** Literal Object.assign sources may establish exactly which keys are written. */
  assigned?: readonly ts.Expression[];
}

export function propertyWrite(
  node: ts.Node,
  isWrite: (node: ts.Node) => number,
  writtenKey: (node: ts.Expression) => string | undefined = literalKey,
): PropertyWrite | undefined {
  if (
    ts.isPropertyAccessExpression(node) ||
    ts.isElementAccessExpression(node)
  ) {
    if (!isWrite(node) && !ts.isDeleteExpression(wrapped(node).parent))
      return undefined;
    return {
      receivers: [node.expression],
      key: ts.isPropertyAccessExpression(node)
        ? node.name.text
        : literalKey(node.argumentExpression),
    };
  }
  if (
    !ts.isCallExpression(node) ||
    !ts.isPropertyAccessExpression(node.expression)
  )
    return undefined;
  const { expression, name } = node.expression;
  const target = node.arguments[0];
  if (!target || !ts.isIdentifier(expression)) return undefined;
  const both = expression.text === "Object" || expression.text === "Reflect";
  const reflectSet = expression.text === "Reflect" && name.text === "set";
  if (
    reflectSet ||
    (both && name.text === "defineProperty") ||
    (expression.text === "Reflect" && name.text === "deleteProperty")
  ) {
    const key = node.arguments[1] && writtenKey(node.arguments[1]);
    const receiver = reflectSet && node.arguments[3];
    return { receivers: receiver ? [target, receiver] : [target], key };
  }
  if (both && name.text === "setPrototypeOf")
    return { receivers: [target], key: undefined };
  if (expression.text !== "Object") return undefined;
  if (name.text === "assign")
    return {
      receivers: [target],
      key: undefined,
      assigned: node.arguments.slice(1),
    };
  if (name.text === "defineProperties")
    return { receivers: [target], key: undefined };
  return undefined;
}

export function propertyWriteKeys(
  write: PropertyWrite,
): (string | undefined)[] {
  if (!write.assigned) return [write.key];
  const keys: (string | undefined)[] = [];
  for (const source of write.assigned) {
    const value = unwrap(source);
    if (!ts.isObjectLiteralExpression(value)) return [undefined];
    for (const property of value.properties)
      keys.push(
        ts.isSpreadAssignment(property) ? undefined : staticName(property.name),
      );
  }
  return keys;
}

/** Every write a program's files make: to bindings, with their values, and
 * to properties, by name; open ones have a key that is not known. */
export interface KnownWrites {
  bindings: Map<ts.Symbol, (ts.Expression | null)[]>;
  properties: Map<string, Set<ts.Expression>>;
  openProperties: Set<ts.Expression>;
  /** The keys that are names: which member such a write is of, that constant's
   * value says. One of another file is exported from there, and the
   * files that use it are analysed again with it. */
  namedKeys: Set<ts.Identifier>;
}
/** The nodes of a file that write to a name or a member, by its syntax alone.
 * Many programs hold the same parsed file, and each asks its own checker what
 * they mean: walked once, it is left with the file. */
const writesIn = new WeakMap<ts.SourceFile, readonly ts.Node[]>();
const noKey = () => undefined;
export function writingNodes(
  file: ts.SourceFile,
  isWrite: (node: ts.Node) => number,
): readonly ts.Node[] {
  const known = writesIn.get(file);
  if (known) return known;
  const found: ts.Node[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isIdentifier(node)
        ? isWrite(node)
        : propertyWrite(node, isWrite, noKey)
    )
      found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(file);
  writesIn.set(file, found);
  return found;
}
/** Read when it is first asked for, once for a program's files. */
export function programWrites(
  program: ts.Program,
  checker: ts.TypeChecker,
  isWrite: (node: ts.Node) => number,
): () => KnownWrites {
  let writes: KnownWrites | undefined;
  const namedKeys = new Set<ts.Identifier>();
  function writtenKey(expression: ts.Expression): string | undefined {
    const key = unwrap(expression);
    if (!ts.isIdentifier(key)) return literalKey(key);
    namedKeys.add(key);
    let symbol = checker.getSymbolAtLocation(key);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (
      declaration &&
      symbol?.declarations?.length === 1 &&
      ts.isVariableDeclaration(declaration) &&
      ts.isVariableDeclarationList(declaration.parent) &&
      declaration.parent.flags & ts.NodeFlags.Const &&
      declaration.initializer
    )
      return literalKey(unwrap(declaration.initializer));
    return undefined;
  }

  function scanned(): KnownWrites {
    const bindings = new Map<ts.Symbol, (ts.Expression | null)[]>();
    const properties = new Map<string, Set<ts.Expression>>();
    const openProperties = new Set<ts.Expression>();
    const addProperty = (name: string, target: ts.Expression) => {
      const previous = properties.get(name);
      if (previous) previous.add(target);
      else properties.set(name, new Set([target]));
    };
    const addProperties = (target: ts.Expression) => {
      openProperties.add(target);
      for (const member of checker.getPropertiesOfType(
        checker.getTypeAtLocation(target),
      ))
        addProperty(member.getName(), target);
    };
    const add = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const symbol = ts.isShorthandPropertyAssignment(node.parent)
          ? checker.getShorthandAssignmentValueSymbol(node.parent)
          : checker.getSymbolAtLocation(node);
        if (symbol) {
          const value = valueAssigned(node) ?? null;
          const previous = bindings.get(symbol);
          if (previous) previous.push(value);
          else bindings.set(symbol, [value]);
        }
      } else {
        const write = propertyWrite(node, isWrite, writtenKey);
        if (write)
          for (const written of write.receivers) {
            if (write.key === undefined) addProperties(written);
            else addProperty(write.key, written);
          }
      }
    };
    // program-reader: object-producers (scoped-readers.ts PROGRAM_READERS)
    for (const file of program.getSourceFiles())
      if (!file.isDeclarationFile)
        for (const node of writingNodes(file, isWrite)) add(node);
    return { bindings, properties, openProperties, namedKeys };
  }
  return () => (writes ??= scanned());
}

/**
 * Follow only captured, explicit value producers for newly accepted literal
 * members. The checker binds names, but its structural type can merge distinct
 * objects. It cannot tell us which literal supplied a value.
 *
 * One file's lookups share what they have read, and no other file's: a cut
 * lookup's answer can depend on what was read before it, and a file analysed
 * alone (analysis-scoped.ts) must come out as it does among all.
 */
export function objectProducers(
  checker: ts.TypeChecker,
  knownWrites: () => KnownWrites,
) {
  const cache = new WeakMap<ts.Node, Values>();
  /**
   * Nodes whose read found no producers without a cut. That answer reads
   * only the program and memo entries that never change, so it is the same
   * on every later read. Without this, every lookup re-read each unknown
   * write target in the program (`mayWrite`): quadratic in a large program.
   */
  const unknown = new WeakSet<ts.Node>();
  const active = new Set<ts.Node>();
  /** Reads cut by a cycle, remembered with their context (object-producers-cuts.ts). */
  const cutState = cutReads();
  /** Reads made by the current lookup (MAX_LOOKUP_READS). */
  let reads = 0;
  /** The write targets of each key, and the open writes, indexed (`mayWrite`). */
  const namedTargets = new Map<string, WriteTargets<ts.Expression, Producer>>();
  let openTargets: WriteTargets<ts.Expression, Producer> | undefined;
  /** The names whose writes were counted at the depth limit. */
  const countedWrites = new Set<string>();
  const returns = new WeakMap<Callable, ReturnValues>();
  function combine<T>(
    inputs: readonly T[],
    get: (input: T) => Values | undefined,
  ): Values | undefined {
    const values = new Set<Producer>();
    for (const input of inputs) {
      const supplied = get(input);
      if (!supplied?.length) return undefined;
      for (const item of supplied) values.add(item);
      if (values.size > MAX_PRODUCERS) return undefined;
    }
    return values.size ? [...values] : undefined;
  }

  function awaited(values: Values): Values | undefined {
    return combine(values, (value) =>
      isAsyncResult(value) ? value.values : [value],
    );
  }

  function returned(fn: Callable): ReturnValues {
    noteReturns(fn);
    const known = returns.get(fn);
    if (known) return known;
    const body = fn.body;
    if (!body || ("asteriskToken" in fn && fn.asteriskToken)) return [];
    const values = ts.isBlock(body) ? returnedBy(body) : [body];
    returns.set(fn, values);
    return values;
  }

  function binding(
    symbol: ts.Symbol | undefined,
    depth: number,
  ): Values | undefined {
    if (!symbol) return undefined;
    if (symbol.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const mutations = knownWrites().bindings.get(symbol) ?? [];
    const declarations = symbol.declarations ?? [];
    for (const declaration of declarations) {
      noteFile(declaration);
      const name = ts.getNameOfDeclaration(declaration);
      if (name && ts.isIdentifier(name)) noteWritten(declaration, name.text);
    }
    const bodies = declarations.filter(
      (node): node is ts.FunctionDeclaration =>
        ts.isFunctionDeclaration(node) && !!node.body,
    );
    if (
      bodies.length === 1 &&
      !mutations.length &&
      declarations.every(ts.isFunctionDeclaration)
    )
      return bodies;
    if (declarations.length !== 1) return undefined;
    const declaration = declarations[0]!;
    if (ts.isSourceFile(declaration)) return [declaration];
    if (ts.isExportAssignment(declaration))
      return read(declaration.expression, depth);
    const initializer = ts.isBindingElement(declaration)
      ? declaration
      : ts.isVariableDeclaration(declaration)
        ? declaration.initializer
        : undefined;
    if (!initializer && !ts.isVariableDeclaration(declaration))
      return undefined;
    const values = initializer ? [initializer, ...mutations] : mutations;
    return combine(values, (value) => (value ? read(value, depth) : undefined));
  }

  function propertyValue(
    object: ts.ObjectLiteralExpression,
    name: string,
    depth: number,
  ): Values | undefined {
    if (mayWrite(object, name, depth)) return undefined;
    const member = ownMember(object, name);
    if (member === null) return [undefined];
    if (!member) return undefined;
    if (ts.isPropertyAssignment(member)) return read(member.initializer, depth);
    if (ts.isShorthandPropertyAssignment(member)) {
      noteNamed(member.name);
      return binding(checker.getShorthandAssignmentValueSymbol(member), depth);
    }
    if (ts.isMethodDeclaration(member)) return [member];
    return undefined;
  }

  function mayWrite(
    object: ts.ObjectLiteralExpression,
    name: string,
    depth: number,
  ): boolean {
    // A write to the same key matters if it can reach this literal or the
    // receiver is opaque. A different proven literal does not alias it.
    // The targets are read in program order through their indexes
    // (object-producers-writes.ts).
    const { properties, openProperties, namedKeys } = knownWrites();
    const named = properties.get(name);
    // Any of these writes can come to be one of this name, or cease to be:
    // nothing else says that this lookup rests on them.
    for (const key of namedKeys) noteNamed(key);
    noteDepth(cutState, depth);
    if (depth >= MAX_DEPTH) {
      noteDepthCut(cutState);
      // Every read is cut before it starts: the first write of this key
      // stops the scan, or every open write is cut. Which there are counts,
      // though none is read.
      if (!countedWrites.has(name)) {
        countedWrites.add(name);
        for (const target of [...(named ?? []), ...openProperties])
          noteFile(target);
      }
      if (named?.size) {
        producerStatistics.cuts++;
        return true;
      }
      producerStatistics.cuts += openProperties.size;
      return false;
    }
    const reads: TargetReads<ts.Expression, Producer> = {
      settled: (target) =>
        cache.get(target) ?? (unknown.has(target) ? null : undefined),
      read: (target) => read(target, depth),
      active,
      cut: (target) => {
        producerStatistics.cuts++;
        noteCut(cutState, target);
      },
      examined: (index, end) => noteExamined(cutState, index, end),
    };
    if (named) {
      let index = namedTargets.get(name);
      if (!index) namedTargets.set(name, (index = writeTargets(named)));
      if (reachedBy(index, object, reads, true)) return true;
    }
    // A direct dynamic write can also add a key absent from the target's type.
    openTargets ??= writeTargets(openProperties);
    return reachedBy(openTargets, object, reads, false);
  }

  function read(
    node: ts.Node,
    depth: number,
    continueChain = false,
  ): Values | undefined {
    const result = readRaw(node, depth);
    // An optional access skips the rest of the chain. At its boundary, the
    // short circuit becomes a regular undefined value (e.g. for `??`).
    return continueChain || !result?.includes(SHORT_CIRCUIT)
      ? result
      : result.map((value) => (value === SHORT_CIRCUIT ? undefined : value));
  }

  function readRaw(node: ts.Node, depth: number): Values | undefined {
    if (++reads > MAX_LOOKUP_READS) throw budgetStop;
    noteRead(cutState, node, depth);
    noteFile(node);
    if (ts.isIdentifier(node)) noteNamed(node);
    if (depth >= MAX_DEPTH) {
      producerStatistics.cuts++;
      noteDepthCut(cutState);
      return undefined;
    }
    if (active.has(node)) {
      producerStatistics.cuts++;
      noteCut(cutState, node);
      return undefined;
    }
    const previous = cache.get(node);
    if (previous) return previous;
    if (unknown.has(node)) return undefined;
    if (
      rememberedRead(
        cutState,
        node,
        depth,
        active,
        (other) => cache.has(other) || unknown.has(other),
        MAX_DEPTH,
      )
    ) {
      producerStatistics.cuts++;
      return undefined;
    }
    active.add(node);
    openRead(cutState, node, depth);
    const cutsBefore = producerStatistics.cuts;
    let settled = true;
    try {
      const result = collect(node, depth + 1);
      if (result) cache.set(node, result);
      else if (producerStatistics.cuts === cutsBefore) unknown.add(node);
      else settled = false;
      return result;
    } finally {
      active.delete(node);
      closeRead(cutState, settled);
    }
  }

  function collect(node: ts.Node, depth: number): Values | undefined {
    if (ts.isObjectLiteralExpression(node) || isCallable(node)) return [node];
    if (node.kind === ts.SyntaxKind.NullKeyword) return [null];
    if (ts.isVoidExpression(node)) return [undefined];
    if (ts.isBindingElement(node)) {
      const { parent, propertyName, name, initializer } = node;
      if (!ts.isObjectBindingPattern(parent) || node.dotDotDotToken)
        return undefined;
      const key = staticName(propertyName ?? name);
      if (key === undefined) return undefined;
      const owner = parent.parent;
      const input = ts.isBindingElement(owner)
        ? owner
        : ts.isVariableDeclaration(owner)
          ? owner.initializer
          : undefined;
      const objects = input && read(input, depth);
      const selected =
        objects &&
        combine(objects, (value) =>
          value &&
          value !== SHORT_CIRCUIT &&
          !isAsyncResult(value) &&
          ts.isObjectLiteralExpression(value)
            ? propertyValue(value, key, depth)
            : undefined,
        );
      return selected && initializer
        ? combine(selected, (value) =>
            value === undefined ? read(initializer, depth) : [value],
          )
        : selected;
    }
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (
        node.text === "undefined" &&
        !symbol?.declarations?.length &&
        checker.getTypeAtLocation(node) === checker.getUndefinedType()
      )
        return [undefined];
      return binding(symbol, depth);
    }
    if (ts.isConditionalExpression(node))
      return combine([node.whenTrue, node.whenFalse], (branch) =>
        read(branch, depth),
      );
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
        node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    ) {
      const left = read(node.left, depth);
      const and =
        node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;
      return (
        left &&
        combine(left, (value) =>
          (value != null) === and ? read(node.right, depth) : [value],
        )
      );
    }
    if (ts.isCallExpression(node)) {
      const callees = read(node.expression, depth, ts.isCallChain(node));
      return (
        callees &&
        combine(callees, (callee) => {
          if (callee === SHORT_CIRCUIT) return [callee];
          if (callee == null)
            return node.questionDotToken ? [SHORT_CIRCUIT] : undefined;
          if (isAsyncResult(callee) || !isCallable(callee)) return undefined;
          const values = combine(returned(callee), (value) =>
            value ? read(value, depth) : [undefined],
          );
          if (
            !values ||
            !(ts.getCombinedModifierFlags(callee) & ts.ModifierFlags.Async)
          )
            return values;
          // `??` before the await sees the promise, even if it fulfills with undefined.
          const results = awaited(values);
          return results && [{ kind: "promise", values: results }];
        })
      );
    }

    const selector =
      ts.isQualifiedName(node) || ts.isPropertyAccessExpression(node)
        ? {
            at: ts.isQualifiedName(node) ? node.right : node.name,
            receiver: ts.isQualifiedName(node) ? node.left : node.expression,
            name: ts.isQualifiedName(node) ? node.right.text : node.name.text,
          }
        : ts.isElementAccessExpression(node)
          ? {
              at: node.argumentExpression,
              receiver: node.expression,
              name: literalKey(node.argumentExpression),
            }
          : undefined;
    if (selector) {
      const { at, receiver, name } = selector;
      if (name === undefined) return undefined;
      const chain = ts.isOptionalChain(node) ? node : undefined;
      const optional =
        chain && "questionDotToken" in chain && chain.questionDotToken;
      const values = read(receiver, depth, !!chain);
      return (
        values &&
        combine(values, (value) => {
          if (value === SHORT_CIRCUIT) return [value];
          if (value == null) return optional ? [SHORT_CIRCUIT] : undefined;
          if (isAsyncResult(value)) return undefined;
          if (ts.isSourceFile(value))
            return binding(checker.getSymbolAtLocation(at), depth);
          return ts.isObjectLiteralExpression(value)
            ? propertyValue(value, name, depth)
            : undefined;
        })
      );
    }

    if (ts.isAwaitExpression(node)) {
      const values = read(node.expression, depth);
      return values && awaited(values);
    }
    if (ts.isNonNullChain(node)) return read(node.expression, depth, true);
    const expression = unwrap(node as ts.Expression);
    return expression !== node ? read(expression, depth) : undefined;
  }

  return (
    receiver: ts.Node,
    name: string,
  ): readonly ts.Declaration[] | undefined | typeof LOOKUP_BUDGET => {
    producerStatistics.lookups++;
    reads = 0;
    try {
      return lookup(receiver, name);
    } catch (error) {
      if (error !== budgetStop) throw error;
      producerStatistics.stopped++;
      return LOOKUP_BUDGET;
    }
  };

  function lookup(
    receiver: ts.Node,
    name: string,
  ): readonly ts.Declaration[] | undefined {
    const values = read(receiver, 0);
    if (!values) return undefined;
    const declarations: ts.Declaration[] = [];
    for (const value of values) {
      if (!value) continue;
      if (
        value === SHORT_CIRCUIT ||
        isAsyncResult(value) ||
        !ts.isObjectLiteralExpression(value)
      )
        return undefined;
      const member = ownMember(value, name);
      if (
        !member ||
        ts.isSetAccessorDeclaration(member) ||
        mayWrite(value, name, 0)
      )
        return undefined;
      declarations.push(member);
    }
    return declarations.length ? declarations : undefined;
  }
}
