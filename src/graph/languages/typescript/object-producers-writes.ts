// SPDX-License-Identifier: MIT
// The write targets of one property name, or the open (dynamic-key) writes,
// in program order, with every target whose read has settled indexed by the
// objects it may be. `mayWrite` (object-producers.ts) asks the index instead
// of reading every target on every call: on a large minified file that scan
// was quadratic. The answer, and the reads and cuts it makes, are the same as
// reading the targets in order.

/** One list of write targets; positions are program order. */
export interface WriteTargets<T, O> {
  readonly targets: readonly T[];
  readonly position: ReadonlyMap<T, number>;
  /** Whether a position's read has settled and is indexed. */
  readonly indexed: Uint8Array;
  /** Positions not indexed yet, ascending. */
  pending: number[];
  /** Lowest indexed position whose settled read found nothing. */
  firstUnknown: number;
  /** Indexed positions whose settled read includes each object, ascending. */
  readonly byObject: Map<O, number[]>;
}

/** How the index reads its targets, at the caller's depth. */
export interface TargetReads<T, O> {
  /** The settled read: its values, null if it found nothing, undefined if unsettled. */
  readonly settled: (target: T) => readonly O[] | null | undefined;
  readonly read: (target: T) => readonly O[] | undefined;
  /** Targets being read now: reading one again is cut. */
  readonly active: ReadonlySet<unknown>;
  /** A read of `target` was cut because it is being read now. */
  readonly cut: (target: T) => void;
  /**
   * The answer depended on which settled targets up to `end` (a position,
   * or Infinity for all) are being read now.
   */
  readonly examined: (index: WriteTargets<T, O>, end: number) => void;
}

export function writeTargets<T, O>(targets: Iterable<T>): WriteTargets<T, O> {
  const list = [...targets];
  return {
    targets: list,
    position: new Map(list.map((target, at) => [target, at])),
    indexed: new Uint8Array(list.length),
    pending: list.map((_, at) => at),
    firstUnknown: Infinity,
    byObject: new Map(),
  };
}

function settle<T, O>(
  index: WriteTargets<T, O>,
  at: number,
  values: readonly O[] | null,
): void {
  // A lookup stopped by its budget can leave a settled position pending.
  if (index.indexed[at]) return;
  index.indexed[at] = 1;
  if (values === null) {
    index.firstUnknown = Math.min(index.firstUnknown, at);
    return;
  }
  for (const value of new Set(values)) {
    const positions = index.byObject.get(value);
    if (!positions) {
      index.byObject.set(value, [at]);
      continue;
    }
    let low = 0;
    let high = positions.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (positions[middle]! < at) low = middle + 1;
      else high = middle;
    }
    positions.splice(low, 0, at);
  }
}

/**
 * Whether a target reaches `object`, as reading the targets in order:
 * `for (t of targets) { v = read(t); if (stops(v)) return true } return false`.
 * `stops` is "includes the object", and with `unknownStops` also "found
 * nothing" (a cut read finds nothing). Only unsettled targets before the
 * first indexed stop are read; a settled target that is being read now
 * counts its cut as the read in order would.
 */
export function reachedBy<T, O>(
  index: WriteTargets<T, O>,
  object: O,
  reads: TargetReads<T, O>,
  unknownStops: boolean,
): boolean {
  const activeIndexed: number[] = [];
  for (const node of reads.active) {
    const at = index.position.get(node as T);
    if (at !== undefined && index.indexed[at]) activeIndexed.push(at);
  }
  // The first indexed position whose read, in order, would stop the loop.
  let stop = unknownStops ? index.firstUnknown : Infinity;
  for (const at of index.byObject.get(object) ?? []) {
    if (at >= stop) break;
    if (!reads.active.has(index.targets[at])) {
      stop = at;
      break;
    }
  }
  if (unknownStops) for (const at of activeIndexed) stop = Math.min(stop, at);
  // Unsettled targets before it are read in order, as before.
  const pending = index.pending;
  const kept: number[] = [];
  let next = 0;
  let reached = Infinity;
  for (; next < pending.length; next++) {
    const at = pending[next]!;
    if (at >= stop) break;
    const target = index.targets[at]!;
    const values = reads.read(target);
    const settled = reads.settled(target);
    if (settled !== undefined) settle(index, at, settled);
    else kept.push(at);
    if (
      unknownStops
        ? !values || values.includes(object)
        : values?.includes(object)
    ) {
      reached = at;
      next++;
      break;
    }
  }
  index.pending = next ? [...kept, ...pending.slice(next)] : pending;
  const end = Math.min(reached, stop);
  // Settled targets being read now, before the end, were cut there.
  for (const at of activeIndexed)
    if (at < end && at !== stop) reads.cut(index.targets[at]!);
  if (
    end === stop &&
    stop !== Infinity &&
    reads.active.has(index.targets[stop])
  )
    reads.cut(index.targets[stop]!);
  reads.examined(index, end);
  return end !== Infinity;
}
