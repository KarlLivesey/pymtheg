// SPDX-License-Identifier: MIT
import ts from "typescript";
import { CheckerInstantiationLimit } from "./checker-bound.js";

/**
 * Taint: a failure with a failed-file cause is a value that passes through
 * every lookup that depends on it.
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

// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
export const memo = new WeakMap<ts.TypeChecker, Taint>();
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
export const walkProgress = {
  phase: "seeds",
  phaseSteps: {} as Record<string, number>,
  causeSteps: 0,
  lastDeclarations: 0,
  lastStop: undefined as string | undefined,
  lastEdges: 0,
};
/** Checkers whose taint walk reached the budget. */
// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
export const exhaustedFor = new WeakSet<ts.TypeChecker>();
/** Whether this checker's taint walk stopped at the budget (its taint is unknown). */
export const taintExhausted = (checker: ts.TypeChecker) =>
  exhaustedFor.has(checker);
/** Whether this checker's walk ran and finished within its budget. */
export const taintFinished = (checker: ts.TypeChecker) =>
  memo.has(checker) && !exhaustedFor.has(checker);
/** Taints of walks that stopped at the budget (see `taintUnknown`). */
export const unknownTaints = new WeakSet<Taint>();
/**
 * Whether this taint is unknown (its walk stopped at the budget). Then only
 * direct bindings of a failed file are answered; every other link of the
 * program is reported `taint-budget-exhausted` (index.ts), including links
 * whose receiver reaches a failed file at depth, which the judge does not
 * search for then (cost; see judge.ts).
 */
export const taintUnknown = (taint: Taint) => unknownTaints.has(taint);
/** Checkers whose walk is skipped: treated as having reached the budget. */
// program-reader: failed-file-walk (scoped-readers.ts PROGRAM_READERS)
export const skipFor = new WeakSet<ts.TypeChecker>();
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
export class DirectCauses extends Map<ts.Symbol, Set<string>> {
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
export const unanswered = (error: unknown): never => {
  if (error instanceof CheckerInstantiationLimit) throw error;
  if (error instanceof RangeError) throw STACK_LIMIT;
  throw error;
};
/** The walk reached its budget. The walk compares it by identity; it never leaves the walk. */
export const BUDGET_REACHED = new Error("taint budget reached");
/**
 * The compiler ran out of stack answering one question (C-52). The walk
 * compares it by identity; it never leaves the walk.
 */
export const STACK_LIMIT = new Error("taint stack limit");
/**
 * The cause of a declaration whose parts could not be read (the compiler ran
 * out of stack on one of them, C-52): whether it depends on a failed file is
 * unknown. It spreads through the fixpoint exactly like a failed file, so
 * whatever depends on that declaration is unknown too, and nothing else.
 * A link it reaches is reported `taint-budget-exhausted`, never answered
 * (index.ts `withoutUnknownCauses`).
 */
export const UNKNOWN_CAUSE = "\u0000taint-unknown";
export const EMPTY: Taint = {
  seeds: new Map(),
  all: new Map(),
  weak: new Map(),
};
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
