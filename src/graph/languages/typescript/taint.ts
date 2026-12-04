// SPDX-License-Identifier: MIT
import ts from "typescript";
import { boundedPhase, CheckerInstantiationLimit } from "./checker-bound.js";
import { isDynamicImportCallee } from "./import-syntax.js";
import { fromVirtual, toVirtual } from "./project.js";
import { bindingSpecifier } from "./symbols.js";
import { TaintRetry } from "./taint-retry.js";

/**
 * Taint: a failure with a failed-file cause is a value that passes through
 * every lookup that depends on it (docs/changes/W2-D.md, "Failed files").
 * Computed once per checker, after binding, over the declarations of the
 * program's valid captured files, with the compiler's own symbol and alias
 * resolution:
 * - seeds: a binding of a failed module (import, re-export, `import =`,
 *   `require`, `module.exports = require(…)`), or of a name that only an
 *   `export *` from a failed module could supply;
 * - a declaration is tainted when anything its meaning depends on refers to
 *   a tainted symbol (see DEPENDENCIES); repeated to a fixpoint.
 */
export interface Taint {
  /** Seeds: bindings that resolve into a failed file. */
  seeds: Map<ts.Symbol, Set<string>>;
  /**
   * Strongly tainted symbols (seeds included), with their causes: what the
   * symbol is, or which members it has, depends on a failed file.
   */
  all: Map<ts.Symbol, Set<string>>;
  /**
   * Weakly tainted symbols: the failed file appears only in a type argument
   * or array element type (`Promise<Job>[]`, `extends Base<Job>`), so member
   * lookups find the same declarations but their result types may differ.
   */
  weak: Map<ts.Symbol, Set<string>>;
}

export interface TaintInput {
  program: ts.Program;
  checker: ts.TypeChecker;
  captured: ReadonlySet<string>;
  resolveModule: (specifier: ts.StringLiteralLike) => string | undefined;
  /** Whether a captured file failed (syntax error). */
  invalid: (path: string) => boolean;
  /**
   * Names the program's failed files declare (top level, namespaces,
   * `declare global`), with those files: an unresolved reference to one is
   * a dependence on them, like an import binding.
   */
  failedNames: ReadonlyMap<string, readonly string[]>;
}

// program-reader: failed-file-walk (scoped.ts PROGRAM_READERS)
const memo = new WeakMap<ts.TypeChecker, Taint>();
/**
 * The most steps one program's taint walk may take: a node visited while
 * looking for seeds or reading a declaration's parts, an edge followed to
 * the fixpoint, and a cause stored, compared or copied. A count, never a time or memory reading, so the outcome
 * depends only on the snapshot. Far above every measured pin
 * (docs/changes/C-13.md). A walk that reaches it stops: its program's taint
 * is unknown, and the module reports every link that would have consulted
 * it as unresolved (`taint-budget-exhausted`), never as untainted.
 */
export const TAINT_BUDGET = 8_000_000;
/** Budgets other than TAINT_BUDGET, per checker (a test passes one in). */
// program-reader: failed-file-walk (scoped.ts PROGRAM_READERS)
const budgetFor = new WeakMap<ts.TypeChecker, number>();
/** Sets this checker's walk budget (tests use a small one; see index.ts). */
export function setTaintBudget(checker: ts.TypeChecker, steps: number): void {
  budgetFor.set(checker, steps);
}
/** Observation counters for evidence and tests: walks, the most steps one took, walks stopped. */
export const taintStatistics = {
  walks: 0,
  maxSteps: 0,
  exhausted: 0,
  /** Per walk (C-52 diagnosis): its size and where its steps went. */
  log: [] as {
    sources: number;
    failed: number;
    declarations: number;
    edges: number;
    steps: Record<string, number>;
    causeSteps: number;
    tainted: number;
    weak: number;
    largestCauses: number;
    exhausted: boolean;
    stoppedBy?: string;
    /** The heap in use when the walk ended (bytes). */
    heapUsed: number;
  }[],
};
/** Phase counters of the walk in progress (C-52 diagnosis). */
let phase = "seeds";
let phaseSteps: Record<string, number> = {};
let causeSteps = 0;
let lastDeclarations = 0;
let lastStop: string | undefined;
let lastEdges = 0;
/** Checkers whose taint walk reached the budget. */
// program-reader: failed-file-walk (scoped.ts PROGRAM_READERS)
const exhaustedFor = new WeakSet<ts.TypeChecker>();
/** Whether this checker's taint walk stopped at the budget (its taint is unknown). */
export const taintExhausted = (checker: ts.TypeChecker) =>
  exhaustedFor.has(checker);
/** Taints of walks that stopped at the budget (see `taintUnknown`). */
const unknownTaints = new WeakSet<Taint>();
/**
 * Whether this taint is unknown (its walk stopped at the budget). Then only
 * direct bindings of a failed file are answered; every other link of the
 * program is reported `taint-budget-exhausted` (index.ts), including links
 * whose receiver reaches a failed file at depth, which the judge does not
 * search for then (cost; see judge.ts).
 */
export const taintUnknown = (taint: Taint) => unknownTaints.has(taint);
/** Checkers whose walk is skipped: treated as having reached the budget. */
// program-reader: failed-file-walk (scoped.ts PROGRAM_READERS)
const skipFor = new WeakSet<ts.TypeChecker>();
/**
 * Treats this checker's taint as unknown without walking: for a program
 * rebuilt from one whose walk reached the budget (the same files, or one
 * fewer). Only ever more conservative: its links are reported
 * `taint-budget-exhausted`, except those that bind a failed file directly.
 */
export function markTaintExhausted(checker: ts.TypeChecker): void {
  skipFor.add(checker);
}
/**
 * The causes of one symbol computed on demand: an unknown walk still answers
 * whether a binding resolves directly into a failed file. Never reports
 * itself empty (`size`), since consumers skip an empty taint.
 */
class DirectCauses extends Map<ts.Symbol, Set<string>> {
  constructor(private readonly compute: (symbol: ts.Symbol) => string[]) {
    super();
    Object.defineProperty(this, "size", { get: () => 1 });
  }
  override get(symbol: ts.Symbol): Set<string> | undefined {
    let set = super.get(symbol);
    if (!set) {
      set = new Set(this.compute(symbol));
      super.set(symbol, set);
    }
    return set.size ? set : undefined;
  }
  override has(symbol: ts.Symbol): boolean {
    return this.get(symbol) !== undefined;
  }
}
/**
 * An exception inside the walk is never a negative answer. A stack limit
 * leaves the walk unknown, as at the budget; anything else (a compiler
 * assertion) goes to the module's containment, which fails the file being
 * read.
 */
const unanswered = (error: unknown): never => {
  if (error instanceof CheckerInstantiationLimit) throw error;
  if (error instanceof RangeError) throw STACK_LIMIT;
  throw error;
};
const BUDGET_REACHED = Symbol("taint budget reached");
/** The compiler ran out of stack answering one question (C-52). */
const STACK_LIMIT = Symbol("taint stack limit");
/**
 * The cause of a declaration whose parts could not be read (the compiler ran
 * out of stack on one of them, C-52): whether it depends on a failed file is
 * unknown. It spreads through the fixpoint exactly like a failed file, so
 * whatever depends on that declaration is unknown too, and nothing else.
 * A link it reaches is reported `taint-budget-exhausted`, never answered
 * (index.ts `withoutUnknownCauses`).
 */
export const UNKNOWN_CAUSE = "\u0000taint-unknown";
/** A destructured binding depends on the property it takes. */
const DESTRUCTURED = true;
/** A reference inside a type argument taints weakly. */
const WEAK_ARGUMENTS = true;
/** A call's arguments taint its result weakly, and only for a generic or overloaded callee. */
const CALL_ARGUMENTS = true;
/** Weak taint passes on only through a value itself, not through the object of a member access. */
const WEAK_THROUGH_VALUE_ONLY = true;
/** The parameters of a signature in a type taint weakly. */
const WEAK_SIGNATURE_PARAMETERS = true;
/** An unresolved name a failed file declares taints like a binding. */
const UNREAD_NAMES = true;
/** A script global a failed script also declares is tainted (scriptGlobalName). */
const MERGED_SCRIPT_GLOBALS = true;
/** A function literal counts by its signature only, not its body. */
const SIGNATURE_ONLY = true;
/** An import type of a failed module is a seed. */
const IMPORT_TYPES = true;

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
const EMPTY: Taint = { seeds: new Map(), all: new Map(), weak: new Map() };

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
function aliasDeclared(
  node: ts.Node,
  checker: ts.TypeChecker,
): ts.Symbol | undefined {
  const bound = (node as { symbol?: ts.Symbol }).symbol;
  if (bound) return bound;
  if (ts.isBinaryExpression(node) && isCommonJsExport(node.left))
    return checker.getSymbolAtLocation(node.left);
  return undefined;
}

/**
 * The name a class, function, enum or variable declares at the top level of
 * a script (the common global scope). A failed script that declares the
 * same global name merges into it or duplicates it (a namespace adds static
 * members and can declare the same member again), so its declarations and
 * members are partly unseen.
 */
export function scriptGlobalName(node: ts.Node): string | undefined {
  if (
    !ts.isClassDeclaration(node) &&
    !ts.isFunctionDeclaration(node) &&
    !ts.isEnumDeclaration(node) &&
    !(
      ts.isVariableDeclaration(node) &&
      ts.isVariableDeclarationList(node.parent) &&
      ts.isVariableStatement(node.parent.parent)
    )
  )
    return undefined;
  const statement = ts.isVariableDeclaration(node) ? node.parent.parent : node;
  const source = statement.parent as ts.SourceFile & {
    externalModuleIndicator?: unknown;
    commonJsModuleIndicator?: unknown;
  };
  if (
    !ts.isSourceFile(source) ||
    source.externalModuleIndicator ||
    source.commonJsModuleIndicator
  )
    return undefined;
  return node.name && ts.isIdentifier(node.name) ? node.name.text : undefined;
}

/** The symbol a declaration (or a CommonJS export assignment) defines. */
function symbolOfDeclaration(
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

export function taintOf(input: TaintInput, failed: boolean): Taint {
  if (!failed) return EMPTY;
  const known = memo.get(input.checker);
  if (known) return known;
  let steps = 0;
  const budget = skipFor.has(input.checker)
    ? 0
    : (budgetFor.get(input.checker) ?? TAINT_BUDGET);
  let allowed = budget;
  const step = () => {
    phaseSteps[phase] = (phaseSteps[phase] ?? 0) + 1;
    if (++steps > allowed) throw BUDGET_REACHED;
  };
  /**
   * C-52: the walk is linear in the program's dependence graph (every edge
   * is followed once per growth of its source), so the budget grows with
   * it: the base, plus EDGE_STEPS per edge. A walk whose cost is linear in
   * its graph finishes; only superlinear growth of cause sets meets it.
   */
  const grow = (edges: number) => {
    if (allowed) allowed = budget + EDGE_STEPS * edges;
  };
  if (budget) taintStatistics.walks++;
  phase = "seeds";
  phaseSteps = {};
  causeSteps = 0;
  lastStop = undefined;
  let result: Taint | undefined;
  try {
    // Each checker call has an instantiation bound; past it the call stops
    // as a stack limit does (checker-bound.ts).
    const retry = new TaintRetry(input.checker);
    return (result = boundedPhase(
      input.checker,
      () => computeTaint(input, step, grow, retry),
      () => retry.site(),
    ));
  } finally {
    taintStatistics.maxSteps = Math.max(taintStatistics.maxSteps, steps);
    if (budget) {
      // program-reader: taint-observation (scoped.ts PROGRAM_READERS)
      const files = input.program
        .getSourceFiles()
        .map((source) => fromVirtual(source.fileName))
        .filter(
          (path): path is string =>
            path !== undefined && input.captured.has(path),
        );
      let largest = 0;
      for (const set of result?.all.values() ?? [])
        largest = Math.max(largest, set.size);
      taintStatistics.log.push({
        sources: files.length,
        failed: files.filter((path) => input.invalid(path)).length,
        declarations: lastDeclarations,
        edges: lastEdges,
        steps: { ...phaseSteps },
        causeSteps,
        tainted: result && !unknownTaints.has(result) ? result.all.size : -1,
        weak: result ? result.weak.size : -1,
        largestCauses: largest,
        exhausted: !result || unknownTaints.has(result),
        ...(lastStop ? { stoppedBy: lastStop } : {}),
        heapUsed: process.memoryUsage().heapUsed,
      });
    }
  }
}

/** Budget steps allowed per dependence edge, above the base (C-52). */
export const EDGE_STEPS = 4;
/**
 * The most failed files one symbol's causes keep (C-52): the first ones the
 * walk reaches, in its order, which depends only on the snapshot. A full set
 * never grows again, so a merge costs at most this many steps, and the
 * fixpoint stays linear in the program's dependence graph however many
 * failed files a name can come from (microsoft/TypeScript's test scripts
 * declare the same names hundreds of times), and a walk that finishes holds
 * one set per tainted symbol (231,000 there: 64 per set exhausted the default
 * heap). A link then names at most this
 * many of its causes. Taint itself (whether a symbol has any cause) is
 * unchanged.
 */
export const CAUSE_CAP = 8;

function computeTaint(
  input: TaintInput,
  step: () => void,
  grow: (edges: number) => void,
  retry: TaintRetry,
): Taint {
  const { program, checker, captured, resolveModule, invalid, failedNames } =
    input;
  const seeds = new Map<ts.Symbol, Set<string>>();
  const all = new Map<ts.Symbol, Set<string>>();
  const weak = new Map<ts.Symbol, Set<string>>();
  /**
   * Cause sets held by more than one symbol: each is copied before it grows.
   * The fixpoint hands a symbol's whole set to each dependent. Copying it
   * every time made memory grow with symbols times causes: on
   * microsoft/TypeScript, about 12,000 failed files, the walk exhausted the
   * heap (docs/changes/C-13.md). The contents are the same.
   */
  const shared = new WeakSet<Set<string>>();
  const add = (
    map: Map<ts.Symbol, Set<string>>,
    symbol: ts.Symbol,
    causes: Iterable<string>,
  ): boolean => {
    // A full set never grows (CAUSE_CAP).
    if ((map.get(symbol)?.size ?? 0) >= CAUSE_CAP) return false;
    // Every cause stored or copied is a step: the budget bounds what the
    // walk holds, not only what it visits.
    const before = phaseSteps[phase] ?? 0;
    try {
      return addInner(map, symbol, causes);
    } finally {
      causeSteps += (phaseSteps[phase] ?? 0) - before;
    }
  };
  const addInner = (
    map: Map<ts.Symbol, Set<string>>,
    symbol: ts.Symbol,
    causes: Iterable<string>,
  ): boolean => {
    const set = map.get(symbol);
    if (!set) {
      if (causes instanceof Set && causes.size) {
        step();
        shared.add(causes);
        map.set(symbol, causes);
        return true;
      }
      const fresh = new Set<string>();
      for (const cause of causes) {
        if (fresh.size >= CAUSE_CAP) break;
        step();
        fresh.add(cause);
      }
      map.set(symbol, fresh);
      return fresh.size > 0;
    }
    if (set === causes) return false;
    let grows = false;
    for (const cause of causes) {
      step();
      if (!set.has(cause)) {
        grows = true;
        break;
      }
    }
    if (!grows) return false;
    let target = set;
    if (shared.has(set)) {
      target = new Set<string>();
      for (const cause of set) {
        step();
        target.add(cause);
      }
    }
    for (const cause of causes) {
      if (target.size >= CAUSE_CAP) break;
      step();
      target.add(cause);
    }
    if (target !== set) map.set(symbol, target);
    return true;
  };
  /** The failed module itself, or the failed modules of its `export *` closure. */
  const failedIn = (module: string, seen: Set<string>): string[] => {
    if (seen.has(module)) return [];
    seen.add(module);
    if (invalid(module)) return [module];
    const source = program.getSourceFile(toVirtual(module));
    if (!source) return [];
    const found: string[] = [];
    for (const statement of source.statements)
      if (
        ts.isExportDeclaration(statement) &&
        !statement.exportClause &&
        statement.moduleSpecifier &&
        ts.isStringLiteralLike(statement.moduleSpecifier)
      ) {
        const next = resolveModule(statement.moduleSpecifier);
        if (next !== undefined) found.push(...failedIn(next, seen));
      }
    return found;
  };
  /** Causes of a module specifier in its own source file and mode. */
  const moduleCauses = (
    specifier: ts.Expression | undefined,
    resolved: boolean,
  ): string[] => {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return [];
    const module = resolveModule(specifier);
    if (module === undefined) return [];
    if (invalid(module)) return [module];
    // Through `export *`: only when the name was not found elsewhere.
    return resolved ? [] : failedIn(module, new Set());
  };
  const resolvedAlias = (symbol: ts.Symbol): boolean => {
    try {
      return !!checker.getAliasedSymbol(symbol).declarations?.length;
    } catch (error) {
      return unanswered(error);
    }
  };
  /** Whether a binding resolves directly into a failed file, for one symbol. */
  const direct = (symbol: ts.Symbol): string[] => {
    const declaration = symbol.declarations?.[0];
    const path =
      declaration && fromVirtual(declaration.getSourceFile().fileName);
    if (!declaration || path === undefined || !captured.has(path)) return [];
    try {
      if (symbol.flags & ts.SymbolFlags.Alias)
        return moduleCauses(bindingSpecifier(symbol), resolvedAlias(symbol));
      // `const b = require("./bad")`, `module.exports = require("./bad")`,
      // `const m = await import("./bad")`.
      let value: ts.Expression | undefined = ts.isVariableDeclaration(
        declaration,
      )
        ? declaration.initializer
        : ts.isBinaryExpression(declaration)
          ? declaration.right
          : undefined;
      while (
        value &&
        (ts.isAwaitExpression(value) || ts.isParenthesizedExpression(value))
      )
        value = value.expression;
      if (
        value &&
        ts.isCallExpression(value) &&
        ((ts.isIdentifier(value.expression) &&
          value.expression.text === "require") ||
          isDynamicImportCallee(value.expression)) &&
        value.arguments.length >= 1
      )
        return moduleCauses(value.arguments[0], false);
      return [];
    } catch (error) {
      // A stack limit here: not known to bind a failed file, so the link
      // is reported `taint-budget-exhausted` like the rest.
      if (error === BUDGET_REACHED || error === STACK_LIMIT) return [];
      throw error;
    }
  };
  try {
    return walk();
  } catch (error) {
    // A stack limit outside one declaration's parts (the seeds): the whole
    // walk is unknown, as at the budget.
    if (error !== BUDGET_REACHED && error !== STACK_LIMIT) throw error;
    lastStop = `${error === STACK_LIMIT ? "stack" : "budget"} in ${phase}`;
    // Unknown, not empty: the module turns every link of this program
    // that consults it into `taint-budget-exhausted` (taintExhausted),
    // except a link that binds a failed file directly, which keeps its
    // cause.
    if (!skipFor.has(checker)) taintStatistics.exhausted++;
    exhaustedFor.add(checker);
    const causes = new DirectCauses(direct);
    const unknown: Taint = { seeds: causes, all: causes, weak: new Map() };
    unknownTaints.add(unknown);
    memo.set(checker, unknown);
    return unknown;
  }
  function walk(): Taint {
    // program-reader: failed-file-walk (scoped.ts PROGRAM_READERS)
    const sources = program.getSourceFiles().filter((source) => {
      const path = fromVirtual(source.fileName);
      return path !== undefined && captured.has(path) && !invalid(path);
    });
    // ----- seeds -----
    const declarations: ts.Node[] = [];
    for (const source of sources) {
      // In source order without recursion: a deep expression (the compiler's
      // own stress tests) cannot exhaust the walk's stack (C-52).
      const pending: ts.Node[] = [source];
      while (pending.length) {
        const node = pending.pop()!;
        const children: ts.Node[] = [];
        ts.forEachChild(node, (child) => {
          children.push(child);
        });
        for (let i = children.length - 1; i >= 0; i--)
          pending.push(children[i]!);
        visitSeed(node);
      }
    }
    retry.leave();
    function visitSeed(node: ts.Node): void {
      try {
        if (retry.enter("seed", node)) throw STACK_LIMIT;
        readSeed(node);
      } catch (error) {
        if (error instanceof CheckerInstantiationLimit) throw error;
        if (!(error === STACK_LIMIT || error instanceof RangeError))
          throw error;
        // A stack limit on this node: its binding (if it has one) is
        // unknown, and it is read again as a declaration, where a limit
        // makes only its own symbol unknown (C-52).
        let symbol: ts.Symbol | undefined;
        try {
          symbol =
            aliasDeclared(node, checker) ?? symbolOfDeclaration(node, checker);
        } catch (inner) {
          if (inner === STACK_LIMIT || inner instanceof RangeError)
            throw STACK_LIMIT;
          throw inner;
        }
        if (!symbol) throw STACK_LIMIT;
        add(seeds, symbol, [UNKNOWN_CAUSE]);
        add(all, symbol, [UNKNOWN_CAUSE]);
        declarations.push(node);
      }
    }
    function readSeed(node: ts.Node): void {
      {
        step();
        const symbol = aliasDeclared(node, checker);
        if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
          const causes = moduleCauses(
            bindingSpecifier(symbol),
            resolvedAlias(symbol),
          );
          if (causes.length) {
            add(seeds, symbol, causes);
            add(all, symbol, causes);
          }
        }
        // `const b = require("./bad")`, `module.exports = require("./bad")`,
        // `const m = await import("./bad")`.
        if (
          ts.isCallExpression(node) &&
          ((ts.isIdentifier(node.expression) &&
            node.expression.text === "require") ||
            isDynamicImportCallee(node.expression)) &&
          node.arguments.length >= 1
        ) {
          const causes = moduleCauses(node.arguments[0], false);
          let holder: ts.Node = node.parent;
          while (
            ts.isAwaitExpression(holder) ||
            ts.isParenthesizedExpression(holder)
          )
            holder = holder.parent;
          const target =
            holder &&
            (ts.isVariableDeclaration(holder) ||
              (ts.isBinaryExpression(holder) && holder.left !== node))
              ? symbolOfDeclaration(holder, checker)
              : undefined;
          if (causes.length && target) {
            add(seeds, target, causes);
            add(all, target, causes);
          }
        }
        // A script global a failed script also declares: which members it
        // has depends on that file (not a seed: the binding itself names a
        // declaration that exists).
        if (MERGED_SCRIPT_GLOBALS) {
          const name = scriptGlobalName(node);
          const files = name === undefined ? undefined : failedNames.get(name);
          if (files?.length) {
            const target = symbolOfDeclaration(node, checker);
            if (target) add(all, target, files);
          }
        }
        if (
          Object.values(DEPENDENCIES).some(
            (parts) => parts(node, checker).length > 0,
          )
        )
          declarations.push(node);
        // JSDoc `@typedef`/`@callback` tags are declarations too.
        for (const doc of (node as { jsDoc?: ts.JSDoc[] }).jsDoc ?? [])
          for (const tag of doc.tags ?? [])
            if (
              (ts.isJSDocTypedefTag(tag) || ts.isJSDocCallbackTag(tag)) &&
              tag.typeExpression
            )
              declarations.push(tag);
      }
    }

    // ----- closure -----
    phase = "references";
    /**
     * Whether a node is a type argument (or array element type) that decides
     * only member types, not which members exist: an argument of a class or
     * interface (`Promise<Job>`, `QueueGetters<Job>`). An argument of a type
     * alias (`Pick<BaseI, "m">`, a mapped type) can decide the members.
     */
    const isTypeArgument = (node: ts.Node): boolean => {
      const parent = node.parent;
      if (
        ts.isTypeReferenceNode(parent) ||
        ts.isExpressionWithTypeArguments(parent)
      ) {
        const name = ts.isTypeReferenceNode(parent)
          ? parent.typeName
          : parent.expression;
        let referenced: ts.Symbol | undefined;
        try {
          referenced = checker.getSymbolAtLocation(
            ts.isQualifiedName(name) ? name.right : name,
          );
          if (referenced && referenced.flags & ts.SymbolFlags.Alias)
            referenced = checker.getAliasedSymbol(referenced);
        } catch (error) {
          referenced = unanswered(error);
        }
        if (
          !referenced ||
          !(
            referenced.flags &
            (ts.SymbolFlags.Class | ts.SymbolFlags.Interface)
          )
        )
          return false;
      }
      return (
        ((ts.isTypeReferenceNode(parent) ||
          ts.isExpressionWithTypeArguments(parent) ||
          ts.isCallExpression(parent) ||
          ts.isNewExpression(parent) ||
          ts.isImportTypeNode(parent)) &&
          !!parent.typeArguments?.includes(node as ts.TypeNode)) ||
        (ts.isArrayTypeNode(parent) && parent.elementType === node)
      );
    };
    /** A dependence of one declaration's symbol on another symbol's taint. */
    interface Edge {
      target: ts.Symbol;
      /** How the other symbol's strong taint reaches the target. */
      fromAll: "strong" | "weak";
      /** Whether its weak taint reaches the target. */
      fromWeak: boolean;
    }
    const dependents = new Map<ts.Symbol, Edge[]>();
    const depend = (on: ts.Symbol, edge: Edge) => {
      // A member of an instantiated generic type depends through its
      // declaration's own symbol.
      const keys = new Set<ts.Symbol>([on]);
      for (const declaration of on.declarations ?? []) {
        const declared = (declaration as { symbol?: ts.Symbol }).symbol;
        if (declared) keys.add(declared);
      }
      for (const key of keys) {
        const edges = dependents.get(key);
        if (edges) edges.push(edge);
        else dependents.set(key, [edge]);
      }
    };
    /** Only a generic or overloaded callee's result depends on its arguments. */
    const argumentsMatter = (call: ts.CallExpression | ts.NewExpression) => {
      try {
        const type = checker.getTypeAtLocation(call.expression);
        const signatures = ts.isNewExpression(call)
          ? type.getConstructSignatures()
          : type.getCallSignatures();
        return (
          signatures.length > 1 ||
          signatures.some((signature) => !!signature.typeParameters?.length)
        );
      } catch (error) {
        return unanswered(error);
      }
    };
    /**
     * Records what a part of a declaration refers to (aliases followed):
     * strong when a reference decides what the declaration is, weak when it
     * sits in a type argument; a name no declaration answers that a failed
     * file declares taints the target directly.
     */
    const reference = (target: ts.Symbol, part: ts.Node) => {
      const visit = (node: ts.Node, inArgument: boolean): void => {
        step();
        if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
          let symbol: ts.Symbol | undefined;
          try {
            symbol = checker.getSymbolAtLocation(node);
          } catch (error) {
            symbol = unanswered(error);
          }
          // The object of a member access gives the member's value only its
          // strong taint (which members exist); its type arguments do not
          // reach a member whose own type does not depend on them.
          const parent = node.parent;
          const object =
            WEAK_THROUGH_VALUE_ONLY &&
            node !== part &&
            ts.isPropertyAccessExpression(parent) &&
            parent.expression === node &&
            !usesOwnerTypeParameters(
              checker,
              checker.getSymbolAtLocation(parent.name),
            );
          // An unresolved name (in a type, the compiler's "unknown" symbol).
          const resolved =
            symbol &&
            (symbol.declarations?.length ||
              symbol.flags & ts.SymbolFlags.Alias);
          if (symbol && resolved)
            for (const step of aliasChain(checker, symbol))
              depend(step, {
                target,
                fromAll: inArgument ? "weak" : "strong",
                fromWeak: !object,
              });
          else if (UNREAD_NAMES && ts.isIdentifier(node)) {
            const files = failedNames.get(node.text);
            if (files?.length) add(inArgument ? weak : all, target, files);
          }
        }
        // `x as T`, `<T>x`: the asserted type replaces the expression's.
        if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
          visit(node.type, inArgument);
          return;
        }
        // A function literal's type is its signature: its parameters'
        // annotations (or defaults) and its return type (or what it returns),
        // never what its body mentions.
        if (
          SIGNATURE_ONLY &&
          (ts.isArrowFunction(node) || ts.isFunctionExpression(node))
        ) {
          for (const parameter of node.parameters) {
            if (parameter.type) visit(parameter.type, true);
            else if (parameter.initializer) visit(parameter.initializer, true);
          }
          if (node.type) visit(node.type, inArgument);
          else
            for (const returned of DEPENDENCIES.inferredReturn!(node, checker))
              visit(returned, inArgument);
          return;
        }
        // `import("./bad")`, `typeof import("./bad")`, `import("./bad").X`.
        if (
          IMPORT_TYPES &&
          ts.isImportTypeNode(node) &&
          ts.isLiteralTypeNode(node.argument) &&
          ts.isStringLiteralLike(node.argument.literal)
        ) {
          const causes = moduleCauses(node.argument.literal, false);
          if (causes.length) add(inArgument ? weak : all, target, causes);
        }
        if (
          CALL_ARGUMENTS &&
          (ts.isCallExpression(node) || ts.isNewExpression(node))
        ) {
          // The callee decides the result; its arguments only through
          // inferred type arguments (weak), and only when they can.
          visit(node.expression, inArgument);
          for (const typeArgument of node.typeArguments ?? [])
            visit(typeArgument, true);
          if (argumentsMatter(node))
            for (const argument of node.arguments ?? []) visit(argument, true);
          return;
        }
        // The parameters of a signature in a type (a function, constructor or
        // method type) decide only what it accepts: weak, through inference.
        const signatureParameter =
          WEAK_SIGNATURE_PARAMETERS &&
          ts.isParameter(node) &&
          (ts.isFunctionTypeNode(node.parent) ||
            ts.isConstructorTypeNode(node.parent) ||
            ts.isCallSignatureDeclaration(node.parent) ||
            ts.isConstructSignatureDeclaration(node.parent) ||
            ts.isMethodSignature(node.parent));
        ts.forEachChild(node, (child) =>
          visit(
            child,
            inArgument ||
              signatureParameter ||
              (WEAK_ARGUMENTS && isTypeArgument(child)),
          ),
        );
      };
      visit(part, false);
    };
    for (const node of declarations) {
      let symbol: ts.Symbol | undefined;
      try {
        if (retry.enter("declaration-symbol", node)) throw STACK_LIMIT;
        symbol = symbolOfDeclaration(node, checker);
      } catch (error) {
        if (error instanceof CheckerInstantiationLimit) throw error;
        // No symbol to mark: the walk is unknown, as before.
        if (error === STACK_LIMIT || error instanceof RangeError)
          throw STACK_LIMIT;
        throw error;
      }
      if (!symbol) continue;
      try {
        if (retry.enter("declaration", node)) throw STACK_LIMIT;
        readDeclaration(node, symbol);
      } catch (error) {
        if (error instanceof CheckerInstantiationLimit) throw error;
        // The compiler (or this walk's own recursion) ran out of stack on
        // one of its parts: this declaration's dependence is unknown, and
        // only what depends on it (C-52).
        if (!(error === STACK_LIMIT || error instanceof RangeError))
          throw error;
        add(all, symbol, [UNKNOWN_CAUSE]);
        continue;
      }
    }
    retry.leave();
    function readDeclaration(node: ts.Node, symbol: ts.Symbol): void {
      for (const parts of Object.values(DEPENDENCIES))
        for (const part of parts(node, checker)) reference(symbol, part);
      // `const { job } = tree`: the destructured property's own taint.
      if (
        DESTRUCTURED &&
        ts.isBindingElement(node) &&
        ts.isObjectBindingPattern(node.parent)
      ) {
        const key = node.propertyName ?? node.name;
        let property: ts.Symbol | undefined;
        try {
          property = ts.isIdentifier(key)
            ? checker.getTypeAtLocation(node.parent).getProperty(key.text)
            : undefined;
        } catch (error) {
          property = unanswered(error);
        }
        if (property)
          depend(property, {
            target: symbol,
            fromAll: "strong",
            fromWeak: true,
          });
      }
    }
    lastDeclarations = declarations.length;
    lastEdges = [...dependents.values()].reduce(
      (n, list) => n + list.length,
      0,
    );
    grow(lastEdges);
    phase = "fixpoint";
    // Nothing reaches a failed file (no binding, import type or global name).
    if (!all.size && !weak.size) {
      memo.set(checker, EMPTY);
      return EMPTY;
    }
    // A worklist to the true fixpoint: taint only grows, over finitely many
    // symbols and causes, so it ends; there is no pass limit.
    const queue = [...new Set([...all.keys(), ...weak.keys()])];
    while (queue.length) {
      const changed = queue.pop()!;
      for (const edge of dependents.get(changed) ?? []) {
        step();
        let grew = false;
        const strong = all.get(changed);
        if (strong?.size)
          grew =
            add(edge.fromAll === "strong" ? all : weak, edge.target, strong) ||
            grew;
        const weakCauses = weak.get(changed);
        if (edge.fromWeak && weakCauses?.size)
          grew = add(weak, edge.target, weakCauses) || grew;
        if (grew) queue.push(edge.target);
      }
    }
    const taint = { seeds, all, weak };
    memo.set(checker, taint);
    return taint;
  }
}
