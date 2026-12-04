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
export class FileMemo<T> {
  private readonly shared = new Map<string, T>();
  private local?: Map<string, T>;
  constructor(private readonly capacity = Infinity) {}
  nextFile(): void {
    this.local = new Map();
  }
  /** C-67 test seam (`lookupProbe.forget`): forget every shared answer. */
  clearShared(): void {
    this.shared.clear();
  }
  get(key: string): T | undefined {
    return this.local?.get(key) ?? this.shared.get(key);
  }
  set(key: string, value: T): void {
    const target = this.local ?? this.shared;
    // Structural scans can ask a different selector for every type/name pair.
    // Keep a bounded batch rather than retaining that Cartesian product. C-67
    // makes recomputation independent of the answers retained before it.
    if (target.size >= this.capacity && !target.has(key)) {
      target.clear();
      count("go.memoCapacityResets");
    }
    target.set(key, value);
  }
}
