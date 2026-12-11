// SPDX-License-Identifier: MIT
import ts from "typescript";

/**
 * The type instantiations one checker call of a bounded phase may perform.
 * A call past it stops as a checker stack limit does, and the phase handles
 * it as one. Without it, Babel's warm-up and dependence-walk queries took
 * the checker out of the default heap; Vitest's largest walk query needs
 * 311,879.
 */
export const QUERY_INSTANTIATIONS = 400_000;

/** Observation counters for tests and evidence. Not a correctness input. */
export const boundStatistics = {
  /** Checker calls stopped at their bound. */
  stops: 0,
  /** The most type instantiations one checker call performed. */
  largestCall: 0,
};

/** A failed-file walk can keep only this location when rebuilding its checker. */
export interface CheckerStopSite {
  position: number;
  key: string;
}

/** Also identified as a stack limit by the warm-up's existing retry. */
export class CheckerInstantiationLimit extends RangeError {
  constructor(readonly site: CheckerStopSite | undefined) {
    super(
      "The TypeScript checker reached its type instantiation bound for one call; handled as a call stack limit",
    );
  }
}

interface Phase {
  bound: number;
  locate: (() => CheckerStopSite | undefined) | undefined;
  stopped?: CheckerInstantiationLimit;
}

let phase: Phase | undefined;

/** The checker's own running count (an internal method of TypeChecker). */
interface Counted {
  getInstantiationCount(): number;
}

/** The bounded call in progress: its checker and last allowed count. */
let active: { checker: Counted; until: number } | undefined;

/**
 * A checker creates its types through the compiler's object allocator,
 * read when the checker is created. This type constructor stops a checker
 * inside a bounded call once its count passes the bound; the compiler
 * itself is unchanged.
 */
function installBound() {
  const allocator = ts as unknown as {
    objectAllocator: { getTypeConstructor(): unknown };
    setObjectAllocator(alloc: { getTypeConstructor(): unknown }): void;
  };
  const Base = allocator.objectAllocator.getTypeConstructor() as new (
    checker: unknown,
    flags: number,
  ) => object;
  class BoundedType extends Base {
    constructor(checker: unknown, flags: number) {
      if (
        active !== undefined &&
        active.checker === checker &&
        active.checker.getInstantiationCount() > active.until
      ) {
        if (phase?.stopped) throw phase.stopped;
        boundStatistics.stops++;
        const stop = new CheckerInstantiationLimit(phase?.locate?.());
        if (phase) phase.stopped = stop;
        throw stop;
      }
      super(checker, flags);
    }
  }
  allocator.setObjectAllocator({ getTypeConstructor: () => BoundedType });
}
installBound();

/**
 * Runs `call` on `checker` with at most `instantiations` type instantiations.
 * A call made while another runs counts toward the outer call's bound.
 */
function bounded<T>(
  checker: ts.TypeChecker,
  instantiations: number,
  call: () => T,
): T {
  if (active !== undefined) return call();
  const counted = checker as unknown as Counted;
  const start = counted.getInstantiationCount();
  active = { checker: counted, until: start + instantiations };
  try {
    return call();
  } finally {
    active = undefined;
    const spent = counted.getInstantiationCount() - start;
    if (spent > boundStatistics.largestCall)
      boundStatistics.largestCall = spent;
  }
}

/** Bounds other than QUERY_INSTANTIATIONS, per checker (tests pass one in). */
// program-reader: instantiation-bound (scoped-readers.ts PROGRAM_READERS)
const boundFor = new WeakMap<ts.TypeChecker, number>();
/** Sets the per-call bound of `checker`'s bounded phases. */
export function setCallBound(checker: ts.TypeChecker, instantiations: number) {
  boundFor.set(checker, instantiations);
}

/**
 * Runs `run`, a phase whose checker calls are each bounded: the warm-up
 * and the failed-file dependence walk (taint.ts). Both treat a stack limit
 * conservatively already. Extraction lookups are never bounded.
 */
export function boundedPhase<T>(
  checker: ts.TypeChecker,
  run: () => T,
  locate?: () => CheckerStopSite | undefined,
): T {
  const outer = phase;
  const current: Phase = {
    bound: boundFor.get(checker) ?? QUERY_INSTANTIATIONS,
    locate,
  };
  phase = current;
  try {
    const result = run();
    // The walk may absorb a stack limit. The checker still needs a rebuild.
    if (current.stopped) throw current.stopped;
    return result;
  } catch (error) {
    throw current.stopped ?? error;
  } finally {
    phase = outer;
  }
}

/** Runs one call on the compiler's own `checker`, bounded inside a phase. */
export function checkerCall<T>(checker: ts.TypeChecker, call: () => T): T {
  if (!phase) return call();
  if (phase.stopped) throw phase.stopped;
  return bounded(checker, phase.bound, call);
}

/**
 * Times any checker reported a body too large for flow analysis (TS2563).
 * The checker reports it exactly when it turns its own flow analysis off,
 * for every later question to it, whichever file asked. Observed through a
 * read of the message, the compiler being unchanged; `watched` is false
 * when the compiler has no such message to watch.
 */
export const flowLimit = { reports: 0, watched: watchFlowLimit() };
function watchFlowLimit(): boolean {
  const messages = (ts as unknown as { Diagnostics?: Record<string, unknown> })
    .Diagnostics;
  const key =
    "The_containing_function_or_module_body_is_too_large_for_control_flow_analysis";
  const message = messages?.[key];
  const own = messages && Object.getOwnPropertyDescriptor(messages, key);
  if (!message || !own?.configurable) return false;
  Object.defineProperty(messages, key, {
    get() {
      flowLimit.reports++;
      return message;
    },
    enumerable: true,
    configurable: true,
  });
  return true;
}
