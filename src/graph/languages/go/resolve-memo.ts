// SPDX-License-Identifier: MIT
import { count } from "../../work.js";

/**
 * C-67: the type hops one lookup may follow from the link that asks: steps
 * into another declaration (a value's declared type or initialiser, a named
 * type, an alias's target, a called function's result, an underlying type).
 * Steps through the parts of one written expression are not hops.
 */
export const MAX_HOPS = 16;

/** C-67: a kept lookup answer and the hops below it that computing it took. */
export interface Kept<T> {
  value: T;
  height: number;
}

/** Global facts seed these lookups. A file can warm its own lookups as it is
 * resolved, independently of which other files had links decided. */
export interface FileMemo<T> {
  readonly shared: Map<string, T>;
  local?: Map<string, T>;
  readonly capacity: number;
}

export function createFileMemo<T>(capacity = Infinity): FileMemo<T> {
  return { shared: new Map<string, T>(), capacity };
}
export function memoNextFile(memo: FileMemo<unknown>): void {
  memo.local = new Map();
}
/** C-67 test seam (`lookupProbe.forget`): forget every shared answer. */
export function memoClearShared(memo: FileMemo<unknown>): void {
  memo.shared.clear();
}
export function memoGet<T>(memo: FileMemo<T>, key: string): T | undefined {
  return memo.local?.get(key) ?? memo.shared.get(key);
}
export function memoSet<T>(memo: FileMemo<T>, key: string, value: T): void {
  const target = memo.local ?? memo.shared;
  // Structural scans can ask a different selector for every type/name pair.
  // Keep a bounded batch rather than retaining that Cartesian product. C-67
  // makes recomputation independent of the answers retained before it.
  if (target.size >= memo.capacity && !target.has(key)) {
    target.clear();
    count("go.memoCapacityResets");
  }
  target.set(key, value);
}

/**
 * The hop budget's state (part of `GoResolver`). How many answers the hop
 * budget or a cycle has cut short: a cached answer (`memo`, `values`,
 * `views`, `selections`, `hiddenMemo`, `externalMemo`) is kept only when
 * none was cut short while computing it.
 *
 * C-67: that alone did not make an answer independent of what was looked
 * up before. An answer computed with hops to spare was reused by a lookup
 * asked deeper, which computed afresh would have been cut short, so a warm
 * cache resolved links a cold one did not (C-56 review). A kept type
 * lookup or value type now records the hops below it (`height`), and is
 * reused only where those hops fit the budget left; otherwise it is
 * computed again, as a cold run would. Every answer is then a function of
 * the snapshot, the query and its depth alone.
 */
export interface HopBudget {
  cutoffs: number;
  /** C-67: the deepest hop reached while computing the current answer. */
  peak: number;
  /** C-67: lookups being answered; one met again on its own route is a cycle. */
  readonly inProgress: Set<string>;
}

export function cut<T>(budget: HopBudget, value: T): T {
  budget.cutoffs++;
  return value;
}
/** C-67: whether a hop at this depth is over the budget; records the hop. */
export function over(budget: HopBudget, depth: number): boolean {
  if (depth > budget.peak) budget.peak = depth;
  if (depth <= MAX_HOPS) return false;
  count("go.hopLimit");
  return true;
}
/**
 * C-67: a cached lookup. A kept answer is reused only when its hops fit
 * what is left of the budget at this depth. A lookup met again while it is
 * being answered is a cycle: it ends at once with `cycle` (no hop is
 * spent), and, like a cut, nothing on that route is kept, so which member
 * of a cycle is asked first cannot change any answer.
 */
export function kept<T>(
  budget: HopBudget,
  memo: FileMemo<Kept<T>>,
  key: string,
  depth: number,
  cycle: T,
  compute: () => T,
): T {
  const hit = memoGet(memo, key);
  if (hit && depth + hit.height <= MAX_HOPS) {
    over(budget, depth + hit.height);
    return hit.value;
  }
  if (budget.inProgress.has(key)) {
    count("go.lookupCycles");
    return cut(budget, cycle);
  }
  const cutoffs = budget.cutoffs;
  const peak = budget.peak;
  budget.peak = depth;
  budget.inProgress.add(key);
  let value: T;
  try {
    value = compute();
  } finally {
    budget.inProgress.delete(key);
  }
  const height = budget.peak - depth;
  budget.peak = Math.max(peak, budget.peak);
  if (budget.cutoffs === cutoffs) memoSet(memo, key, { value, height });
  return value;
}
