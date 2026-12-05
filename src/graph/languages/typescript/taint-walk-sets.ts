// SPDX-License-Identifier: MIT
import type ts from "typescript";
import { CAUSE_CAP, walkProgress } from "./taint-state.js";

/** Whether a cause list is a stored cause set, which can be shared as is. */
const isCauseSet = (causes: Iterable<string>): causes is Set<string> =>
  causes instanceof Set;

/**
 * The taint walk's cause store: `add` merges causes into a symbol's set and
 * says whether it grew. Every cause stored or copied is a step.
 */
export function causeAdder(step: () => void) {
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
    const before = walkProgress.phaseSteps[walkProgress.phase] ?? 0;
    try {
      return addInner(map, symbol, causes);
    } finally {
      walkProgress.causeSteps +=
        (walkProgress.phaseSteps[walkProgress.phase] ?? 0) - before;
    }
  };
  const addInner = (
    map: Map<ts.Symbol, Set<string>>,
    symbol: ts.Symbol,
    causes: Iterable<string>,
  ): boolean => {
    const set = map.get(symbol);
    if (!set) {
      if (isCauseSet(causes) && causes.size) {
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
  return add;
}
