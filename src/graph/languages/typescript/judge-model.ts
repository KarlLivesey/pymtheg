// SPDX-License-Identifier: MIT
import ts from "typescript";
import { type Taint } from "./taint.js";

/**
 * The structural judgement (P-E, default-deny; docs/changes/W2-D.md, "The
 * structural rule"): what a receiver's type is, derived from the source,
 * never from the route its value took and never from whatever the checker
 * found. It runs when a receiver's chain is tainted at any depth. Every step
 * is trusted only through an EXPLICIT case below; an expression kind, a
 * declaration (member) kind, a type-node kind, a contextual position, an
 * iterable, an awaited value or a callee this module has no case for is
 * FAILED (the `default` of each table, `unhandled`).
 *
 * Substitution is explicit: a type node is interpreted under an environment
 * that maps each type parameter in scope (the owner's, the method's, the
 * alias's) to the judgement of its argument; a type parameter is tainted
 * only if its argument is. `this` denotes the receiver's own judged type.
 * Alias references expand under the environment of their arguments, with a
 * visited set and no depth limit.
 */
export type Judged =
  | { k: "clean" }
  | { k: "failed"; why: string }
  /** An instance of a class or interface: its member set is its own. */
  | { k: "object"; symbol: ts.Symbol; env: Env; self?: Judged | undefined }
  | {
      k: "literal";
      node: ts.TypeLiteralNode;
      env: Env;
      self?: Judged | undefined;
    }
  | { k: "objectLiteral"; node: ts.ObjectLiteralExpression }
  | {
      k: "function";
      decls: readonly ts.SignatureDeclaration[];
      env: Env;
      self?: Judged | undefined;
      /** `fn.call` / `fn.apply` / `fn.bind` of the function. */
      relay?: "call" | "apply" | "bind" | undefined;
    }
  /** A class, namespace or module as a value. */
  | { k: "static"; symbol: ts.Symbol }
  | { k: "union"; parts: Judged[] }
  | { k: "tuple"; elements: Judged[]; rest?: Judged | undefined }
  /** A type the checker derived from inputs that are all untainted (R-2). */
  | { k: "checked"; type: ts.Type }
  /**
   * A computation over untainted inputs whose instantiation cannot be
   * derived here: not tainted, but any use of it is unhandled (FAILED).
   */
  | { k: "opaque"; why: string };
export type Env = ReadonlyMap<ts.Symbol, () => Judged>;

// Mutation switches (each default can be turned into KEEP for a mutation).
export const DENY_EXPRESSION = true;
export const DENY_TYPE = true;
export const DENY_DECLARATION = true;
export const DENY_CONTEXTUAL = true;
export const DENY_ELEMENT = true;
export const DENY_AWAIT = true;
export const DENY_CALL = true;
/** Alias expansion depth limit; 0 means none (mutation: reintroduce one). */
export const ALIAS_LIMIT = 0;
/** How a type parameter is judged: by its argument (mutations: all / none). */
export const TYPE_PARAMETERS = "argument" as "argument" | "all" | "none";
/** `this` denotes the receiver (mutation: drop the environment). */
export const THIS_ENVIRONMENT = true;
/** O2: overloads whose parameter types depend on a failed file. */
export const FAILED_PARAMETER_OVERLOADS = true;
/** R-1: overloads that all return one class keep its member set. */
export const SAME_CLASS_OVERLOADS = true;

/**
 * C-47: the most steps one judgement may take, and the deepest nesting of
 * its recursive paths (type, expression, taint check and key). A step is one
 * type, expression, taint check or checker-type judgement actually computed
 * (a memoised answer costs none). Judgements independent of any judgement
 * still in progress are memoised for the program. The counts
 * depend only on the source and on the judgements made
 * before in the same program, which the module makes in a fixed order. The
 * depth bound counts every recursive path of the judgement, so a deep
 * judgement ends at the count, not at the engine's stack; the checker's own
 * recursion is not counted, and a stack overflow inside it counts as the
 * depth bound.
 */
export const JUDGE_BUDGET = 200_000;
/**
 * C-47: the most judgement steps one program's judge may take in all. Once it
 * is reached, every further judgement of the program stops at the bound, so
 * the worst case is bounded in total, not per link.
 */
export const JUDGE_PROGRAM_BUDGET = 8_000_000;
export const JUDGE_DEPTH = 100;
/** Budgets other than the defaults, per checker (a test passes them in). */
// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
export const judgeBudgetFor = new WeakMap<ts.TypeChecker, number>();
export const judgeProgramBudgetFor = new WeakMap<ts.TypeChecker, number>();
export function setJudgeBudget(checker: ts.TypeChecker, steps: number): void {
  judgeBudgetFor.set(checker, steps);
}
export function setJudgeProgramBudget(
  checker: ts.TypeChecker,
  steps: number,
): void {
  judgeProgramBudgetFor.set(checker, steps);
}
/** C-52: the two dependence graphs share a separate allowance per program. */
export const GRAPH_BUDGET = 200_000;
export const GRAPH_PROGRAM_BUDGET = 8_000_000;
export interface GraphBudgets {
  steps?: number;
  programSteps?: number;
}
// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
export const graphBudgetsFor = new WeakMap<ts.TypeChecker, GraphBudgets>();
export function setGraphBudgets(
  checker: ts.TypeChecker,
  budgets: GraphBudgets,
): void {
  graphBudgetsFor.set(checker, budgets);
}
/** Observation counters for structural judgements and dependence graphs. */
export const judgeStatistics = {
  judgements: 0,
  maxSteps: 0,
  maxDepth: 0,
  exhausted: 0,
  graphQueries: 0,
  /** Refusals at either graph step limit. */
  graphBudgetRefusals: 0,
  /** Cumulative storage allocated to dependence graph causes, in 32-bit words. */
  causeWordsAllocated: 0,
};
export const JUDGE_BOUND_REASON =
  "the structural judgement reached its bound (judge-budget-exhausted)";
/** Thrown when one judgement reaches its step or depth bound (C-47). */
export class JudgeLimit extends Error {
  constructor(readonly bound: "steps" | "depth") {
    // One reason for every bound (steps, depth, or a stack overflow, which
    // counts as depth), so the stored reason does not depend on which one
    // the engine reached first.
    super(JUDGE_BOUND_REASON);
  }
}

export const CLEAN: Judged = { k: "clean" };
export const EMPTY: Env = new Map();
export const NONE: ReadonlySet<ts.Node> = new Set();
export const failed = (why: string): Judged => ({ k: "failed", why });

export interface JudgeInput {
  checker: ts.TypeChecker;
  program: ts.Program;
  taint: Taint;
  failedNames: ReadonlyMap<string, readonly string[]>;
  /** The failed captured file a module specifier resolves to, if any. */
  failedModule: (specifier: ts.Expression) => string | undefined;
  /** Whether a class or interface's member set reaches a failed file. */
  memberSetTainted: (symbol: ts.Symbol) => boolean;
}

export interface Judge {
  expression(node: ts.Expression | ts.QualifiedName): Judged;
  tainted(judged: Judged): boolean;
  /** O2: the failed files a signature's parameter or constraint types depend on. */
  signatureDependsOnFailed(signature: ts.SignatureDeclaration): string[];
  /**
   * The gate (i): the failed files a node reaches at any depth, through
   * every name in it to its declarations (types, initialisers, bodies).
   */
  reaches(node: ts.Node): string[];
}

export type Handler<T extends ts.Node, C> = (node: T, context: C) => Judged;
export const table = <T extends ts.Node, C>(
  entries: Record<string, Handler<T, C>>,
): Map<ts.SyntaxKind, Handler<T, C>> => {
  const map = new Map<ts.SyntaxKind, Handler<T, C>>();
  for (const [name, handler] of Object.entries(entries)) {
    const kind = ts.SyntaxKind[name as keyof typeof ts.SyntaxKind];
    if (kind === undefined) throw new Error(`no syntax kind ${name}`);
    map.set(kind, handler);
  }
  return map;
};
export const kindName = (kind: ts.SyntaxKind): string => {
  for (const [name, value] of Object.entries(ts.SyntaxKind))
    if (value === kind && !/^(First|Last)/.test(name)) return name;
  return String(kind);
};

export const LIBRARY_ITERABLES = new Set([
  "Array",
  "ReadonlyArray",
  "ConcatArray",
  "Set",
  "ReadonlySet",
]);
export const LIBRARY_ENTRIES = new Set(["Map", "ReadonlyMap"]);
export const PROMISES = new Set(["Promise", "PromiseLike"]);
export const FUNCTION_MEMBERS = new Set([
  "length",
  "name",
  "toString",
  "arguments",
  "caller",
]);

export interface TypeContext {
  env: Env;
  self?: Judged | undefined;
  visiting: ReadonlySet<ts.Node>;
  /** The expression whose checker type is this node's instantiation. */
  at?: ts.Node | undefined;
}

/** The kinds each table handles (asserted by a test, visible in review). */
export const HANDLED: Record<string, readonly string[]> = {};
