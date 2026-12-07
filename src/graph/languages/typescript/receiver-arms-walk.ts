// SPDX-License-Identifier: MIT
/**
 * The receiver walk's shared parts (receiver-arms.ts): the arm types, the
 * limits and counters, and the state and guarded recursion every step uses.
 * Each receiver-arms-*.ts file adds its steps to the walk `w`, and calls
 * the others' through it.
 */
import ts from "typescript";

export interface Arm {
  readonly type: ts.Type;
  /** An array literal producer, whose elements an element access walks. */
  readonly array?: ts.ArrayLiteralExpression;
  /**
   * An array derived from another whose elements have several producers
   * (`list.filter(…)`, `list.slice(1)`): those producers' arms, which any
   * element of it can be (C-41 review 2).
   */
  readonly items?: readonly Arm[];
  /** An object literal producer, whose properties and spreads a member read walks. */
  readonly literal?: ts.ObjectLiteralExpression;
  /**
   * A generic call's result whose type arguments the walk could not prove
   * unreduced: `type` is its instantiated type, `generic` the same type as
   * declared, type parameters left open. A member is taken from such an arm
   * only when the declared type has it with the same declarations: then it
   * is the container's own member (`Assertion<T>.toBe`), whatever arm the
   * checker reduced `T` to. A member reached through `T` itself is not.
   */
  readonly generic?: ts.Type;
}

export type Arms = readonly Arm[] | undefined;

/** The declaration's type is written (or otherwise never reduced). */
export const WRITTEN = Symbol("written");

export type DeclarationArms = Arms | typeof WRITTEN;

const MAX_ARMS = 16;

/**
 * Nested steps followed before giving up (unresolved). A cached result
 * counts at the depth its computation reached below it, so the limit does
 * not depend on what earlier walks cached. Low enough that the walk's own
 * recursion cannot exhaust the stack at the limit, so the outcome depends
 * on this count, not on how deep the process already is (C-41 review 3). A
 * stack overflow inside the walk is the checker's limit (extract.ts:
 * CheckerLimit, the program is rebuilt), never an answer.
 */
export const MAX_DEPTH = 200;

/**
 * Expressions one member call's walk may compute before it gives up
 * (unresolved). It bounds the work: results touched by a cycle are never
 * cached, so a self-assigned `let` under nested choices is recomputed
 * exponentially (C-41 review 3). A result an earlier walk cached costs
 * nothing; the largest count on the 19 pins is far below this (C-41 note).
 */
export const MAX_STEPS = 100_000;

let stepBudget = MAX_STEPS;

/**
 * Tests only: sets the step budget (MAX_STEPS when omitted), so that a test
 * can place it exactly at a walk's count (C-41 review 4).
 */
export function setStepBudget(budget = MAX_STEPS): void {
  stepBudget = budget;
}

/** Array methods whose callback's first parameter is an element. */
export const ELEMENT_CALLBACKS = new Set([
  "forEach",
  "map",
  "filter",
  "find",
  "findLast",
  "findIndex",
  "findLastIndex",
  "some",
  "every",
  "flatMap",
]);

export type Callable =
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.ArrowFunction
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration;

export const hasBody = (node: ts.Node): node is Callable =>
  (ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isGetAccessorDeclaration(node)) &&
  !!node.body;

/** Parentheses, `satisfies` and `!` keep the value; an assertion writes a type. */
export function skipValue(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  )
    current = current.expression;
  return current;
}

export const NO_ARMS: readonly Arm[] = [];

/**
 * The files whose syntax receiver walks read (C-41; scoped.ts receiver walk
 * input). A walk reads another file's nodes only by asking the checker for
 * a symbol's declarations or a signature's declaration, by scanning a file
 * for a name (identifier-index.ts), or by taking entries from a program-wide
 * scan (member writes); it then moves only within that node's file. Every
 * such node is recorded where it is obtained, and every step records the
 * nodes it is given and returns. Each collection is a set on this stack; a
 * cached answer carries the reads of the computation that cached it (see
 * readsUnder), so a walk that uses it reads them too.
 */
const readStack: Set<ts.SourceFile>[] = [];

/** Records the file of `node` as read by the walks being collected. */
export function noteRead(node: ts.Node | undefined): void {
  const top = readStack.at(-1);
  if (top && node) top.add(node.getSourceFile());
}

/**
 * Records the nodes `value` holds: a node, a list, set or map of them, or
 * arms (their producer nodes and the arms they stand for).
 */
function noteValue(value: unknown, seen = new WeakSet<object>()): void {
  if (!readStack.length || !value || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  if (Array.isArray(value) || value instanceof Set) {
    for (const item of value) noteValue(item, seen);
    return;
  }
  if (value instanceof Map) {
    for (const item of value.values()) noteValue(item, seen);
    return;
  }
  const node = value as Partial<ts.Node> & Partial<Arm>;
  if (typeof node.kind === "number" && typeof node.getSourceFile === "function")
    noteRead(node as ts.Node);
  else if ("type" in node) {
    noteRead(node.array);
    noteRead(node.literal);
    noteValue(node.items, seen);
  }
}

/**
 * Collects the files the walks in `run` read, for one extracted file: the
 * outermost collection.
 */
export function collectReads<T>(run: () => T): {
  value: T;
  reads: Set<ts.SourceFile>;
} {
  const reads = new Set<ts.SourceFile>();
  readStack.push(reads);
  try {
    return { value: run(), reads };
  } finally {
    readStack.pop();
    const outer = readStack.at(-1);
    if (outer) for (const file of reads) outer.add(file);
  }
}

/**
 * Runs `read`, then adds to the caller's reads every file any run under
 * `key` read: a cache keyed by `key` answers later calls without reading,
 * and those answers still depend on what the first run read.
 */
export function readsUnder<T>(
  memo: WeakMap<object, Set<ts.SourceFile>>,
  key: object,
  read: () => T,
): T {
  if (!readStack.length) return read();
  const reads = memo.get(key) ?? new Set<ts.SourceFile>();
  memo.set(key, reads);
  readStack.push(reads);
  try {
    return read();
  } finally {
    readStack.pop();
    const outer = readStack.at(-1)!;
    for (const file of reads) outer.add(file);
  }
}

/**
 * The steps with their reads recorded: each step's node arguments and
 * results, and, through readsUnder keyed by its first argument (the key of
 * the step's own cache), whatever its runs read.
 */
export function recordedSteps<T extends Record<string, unknown>>(steps: T): T {
  const recorded: Record<string, unknown> = {};
  for (const [name, step] of Object.entries(steps)) {
    if (typeof step !== "function") {
      recorded[name] = step;
      continue;
    }
    const memo = new WeakMap<object, Set<ts.SourceFile>>();
    const run = step as (...args: unknown[]) => unknown;
    recorded[name] = (...args: unknown[]) => {
      if (!readStack.length) return run(...args);
      const key = args[0];
      const call = () => {
        for (const arg of args) noteValue(arg);
        const result = run(...args);
        noteValue(result);
        return result;
      };
      return key !== null && typeof key === "object"
        ? readsUnder(memo, key, call)
        : collectReads(call).value;
    };
  }
  return recorded as T;
}

/** A symbol's declarations, recorded as read. */
export function declarationsOf(
  symbol: ts.Symbol | undefined,
): ts.Declaration[] {
  const declarations = symbol?.declarations ?? [];
  for (const declaration of declarations) noteRead(declaration);
  return declarations;
}

/** A signature's declaration, recorded as read. */
export function signatureDeclaration(
  signature: ts.Signature | undefined,
): ts.SignatureDeclaration | ts.JSDocSignature | undefined {
  const declaration = signature?.declaration;
  noteRead(declaration);
  return declaration;
}

/** Observation counters (C-41 review 2): member calls walked, expressions computed. */
export const receiverStatistics = {
  calls: 0,
  expressions: 0,
  /** The largest step count and nesting depth one call reached. */
  maxSteps: 0,
  maxDepth: 0,
  /** Calls that reached MAX_STEPS or MAX_DEPTH. */
  budgetCuts: 0,
  depthCuts: 0,
  /** Unverified receiver walks that keep the checker's declaration. */
  keptOther: 0,
};

/** One member call's walk counters, which every step updates. */
export interface WalkCounters {
  depth: number;
  /** This call's step count (MAX_STEPS) and deepest nesting. */
  steps: number;
  deepest: number;
  overBudget: boolean;
  overDepth: boolean;
  /** The deepest level reached since the current computation began. */
  reach: number;
  /**
   * Failures caused by the depth limit or a cycle: a result computed while
   * one happened depends on where the walk started, so it is not cached
   * (C-41 review 2).
   */
  cuts: number;
}

/**
 * The steps the receiver-arms-*.ts files add to the walk, through which
 * they call each other.
 */
export interface WalkSteps {
  arms: (expression: ts.Expression) => Arms;
  sameDeclarations: (one: ts.Symbol, other: ts.Symbol) => boolean;
  instantiatedMember: (member: ts.Symbol) => boolean;
  identifier: (node: ts.Identifier) => Arms;
  withRewrites: (
    declaration:
      | ts.ParameterDeclaration
      | ts.VariableDeclaration
      | ts.BindingElement,
    bound: () => DeclarationArms,
  ) => DeclarationArms;
  declarationArms: (declaration: ts.Declaration) => DeclarationArms;
  symbolArms: (symbol: ts.Symbol) => DeclarationArms;
  memberWrites: (
    declaration:
      | ts.PropertyDeclaration
      | ts.PropertyAssignment
      | ts.ShorthandPropertyAssignment
      | ts.PropertyAccessExpression,
  ) => ts.Expression[] | undefined;
  thisOwner: (node: ts.Node) => ts.Node | undefined;
  outerOf: (node: ts.Node) => ts.Node;
  skipParentheses: (expression: ts.Expression) => ts.Expression;
  baseClasses: (
    cls: ts.ClassLikeDeclaration,
  ) => ts.ClassLikeDeclaration[] | undefined;
  references: (node: ts.Node, depth?: number) => Set<ts.Node> | undefined;
  nameReferences: (
    declaration:
      | ts.VariableDeclaration
      | ts.ClassDeclaration
      | ts.FunctionDeclaration,
  ) => Set<ts.Node> | undefined;
  callableTypeMayExposeReceiver: (type: ts.Type) => boolean;
  callableValueMayExposeReceiver: (expression: ts.Expression) => boolean;
  assignedMethodMayExposeReceiver: (ref: ts.Node) => boolean;
  onlyOne: (set: ReadonlySet<ts.Node> | undefined) => ts.Node | undefined;
  freshObjects: (
    value: ts.Expression,
    depth?: number,
  ) => ReadonlySet<ts.Node> | undefined;
  instanceReferences: (
    cls: ts.ClassLikeDeclaration,
    depth?: number,
  ) => Set<ts.Node> | undefined;
  memberUse: (ref: ts.Node) => boolean;
  parameter: (declaration: ts.ParameterDeclaration) => DeclarationArms;
  call: (start: ts.CallExpression) => Arms;
  argumentsUnreduced: (
    call: ts.CallExpression | ts.NewExpression,
    skipFunctions?: boolean,
  ) => boolean;
  returned: (fn: Callable) => Arms;
  returnExpressions: (fn: Callable) => readonly ts.Expression[] | undefined;
  callAccepted: (call: ts.CallExpression | ts.NewExpression) => boolean;
  reducible: (found: readonly Arm[]) => boolean;
  property: (
    owners: Arms,
    name: string,
    at: ts.Node,
    owner?: ts.Expression,
  ) => Arms;
  open: (type: ts.Type) => boolean;
  agrees: (owners: readonly Arm[], owner: ts.Expression | undefined) => boolean;
  element: (
    owners: Arms,
    index: number | undefined,
    at: ts.Node,
    owner?: ts.Expression,
  ) => Arms;
}

/** The walk: its state, counters and every file's steps. */
export type Walk = ReturnType<typeof createWalk> & WalkSteps;

/** The walk's state and its shared steps; receiverArms adds the others. */
export function createWalk(
  checker: ts.TypeChecker,
  isWrite: (node: ts.Node) => number,
  program?: ts.Program,
) {
  const w: WalkCounters = {
    depth: 0,
    steps: 0,
    deepest: 0,
    overBudget: false,
    overDepth: false,
    reach: 0,
    cuts: 0,
  };
  const values = new WeakMap<ts.Node, Arms | null>();
  const declared = new WeakMap<ts.Node, DeclarationArms | null>();
  const active = new Set<ts.Node>();
  /** Array literals whose elements are being followed (see element). */
  const arraysActive = new Set<ts.Node>();
  /** Members of object literals being looked up (see literalMember). */
  const membersActive = new Map<ts.Node, Set<string>>();
  const checking = new Set<ts.Node>();
  /**
   * How deep each cached result's computation reached below it (itself
   * included), so a cached result counts as deep as computing it would.
   */
  const valueHeights = new WeakMap<ts.Node, number>();
  const declaredHeights = new WeakMap<ts.Node, number>();
  const heightsOf = new WeakMap<object, WeakMap<ts.Node, number>>([
    [values, valueHeights],
    [declared, declaredHeights],
  ]);
  /** Counts one computed expression; false (a cut) once the budget is spent. */
  const step = () => {
    w.steps++;
    if (w.steps <= stepBudget) return true;
    w.overBudget = true;
    w.cuts++;
    return false;
  };
  /** Whether a cached result of `height` fits under the depth limit here. */
  const fits = (height: number) => {
    const level = w.depth + height;
    if (level > MAX_DEPTH) {
      w.overDepth = true;
      w.cuts++;
      return false;
    }
    if (level > w.reach) w.reach = level;
    if (level > w.deepest) w.deepest = level;
    return true;
  };
  /** Enters one nested step; false (a cut) at the depth limit. */
  const enter = () => {
    if (w.depth >= MAX_DEPTH) {
      w.overDepth = true;
      w.cuts++;
      return false;
    }
    w.depth++;
    if (w.depth > w.reach) w.reach = w.depth;
    if (w.depth > w.deepest) w.deepest = w.depth;
    return true;
  };
  const options: ts.CompilerOptions = program?.getCompilerOptions() ?? {};

  const typeAt = (node: ts.Node) =>
    checker.getNonNullableType(checker.getTypeAtLocation(node));
  const leaf = (node: ts.Node): Arms => [{ type: typeAt(node) }];
  const nullish = (type: ts.Type) =>
    !!(
      type.flags &
      (ts.TypeFlags.Undefined |
        ts.TypeFlags.Null |
        ts.TypeFlags.Void |
        ts.TypeFlags.Never)
    );

  function merge(lists: readonly Arms[]): Arms {
    const arms: Arm[] = [];
    for (const list of lists) {
      if (!list) return undefined;
      for (const found of list) {
        if (!found.array && !found.items && nullish(found.type)) continue;
        // A primitive literal is its primitive: no member differs.
        const arm =
          !found.array &&
          !found.items &&
          found.type.flags & ts.TypeFlags.Literal
            ? { type: checker.getBaseTypeOfLiteralType(found.type) }
            : found;
        if (
          arms.some((known) =>
            arm.array
              ? known.array === arm.array
              : arm.items
                ? known === arm
                : arm.literal
                  ? known.literal === arm.literal
                  : !known.array &&
                    !known.items &&
                    !known.literal &&
                    known.type === arm.type &&
                    known.generic === arm.generic,
          )
        )
          continue;
        arms.push(arm);
        if (arms.length > MAX_ARMS) return undefined;
      }
    }
    return arms;
  }

  /** Per cache, the files each entry's computation read (readsUnder). */
  const readsOf = new WeakMap<object, WeakMap<object, Set<ts.SourceFile>>>();
  /** Guarded, cached recursion over a node; a cached answer brings its reads. */
  function guarded<T>(
    cache: WeakMap<ts.Node, T | null>,
    node: ts.Node,
    compute: () => T,
  ): T | undefined {
    let memo = readsOf.get(cache);
    if (!memo) readsOf.set(cache, (memo = new WeakMap()));
    return readsUnder(memo, node, () => {
      noteRead(node);
      return guardedRun(cache, node, compute);
    });
  }
  function guardedRun<T>(
    cache: WeakMap<ts.Node, T | null>,
    node: ts.Node,
    compute: () => T,
  ): T | undefined {
    const heights = heightsOf.get(cache);
    const known = cache.get(node);
    if (known !== undefined) {
      if (!fits(heights?.get(node) ?? 1)) return undefined;
      return known === null ? undefined : known;
    }
    if (active.has(node)) {
      w.cuts++;
      return undefined;
    }
    if (!step() || !enter()) return undefined;
    active.add(node);
    const before = w.cuts;
    const outer = w.reach;
    w.reach = w.depth;
    try {
      const result = compute();
      if (result !== undefined || w.cuts === before) {
        cache.set(node, result === undefined ? null : result);
        heights?.set(node, w.reach - w.depth + 1);
      }
      return result;
    } finally {
      w.depth--;
      if (outer > w.reach) w.reach = outer;
      active.delete(node);
    }
  }

  return Object.assign(w, {
    guarded,
    values,
    leaf,
    merge,
    checker,
    options,
    typeAt,
    declared,
    isWrite,
    program,
    fits,
    checking,
    step,
    enter,
    membersActive,
    arraysActive,
    active,
    nullish,
  });
}
