// SPDX-License-Identifier: MIT

// An incomplete lookup can replay only while its cycle tests give the same
// answers. A trace records the ancestor tests the evaluation actually used.
// Recorded tests per trace. A larger trace costs matching time and memory: an
// answer that exceeds it is recomputed, never reused. Workspaces whose
// cfg-gated glob cycles revisit one module under many condition sets need
// traces beyond a few hundred tests to reuse answers at all.
export const lookupTraceLimit = 4_096;
const noSuffixes: readonly (readonly [string, number])[] = [];
export const lookupDepth = 128;
export type ImportExpansion = { key: string; length: number };

/** The ancestor tests one lookup's evaluation used. */
export interface LookupTrace {
  readonly required: Set<string>;
  readonly excluded: Set<string>;
  suffixes?: Map<string, number>;
  shorterSuffixes?: Map<string, number>;
  depth: number;
  valid: boolean;
}

export function createLookupTrace(): LookupTrace {
  return { required: new Set(), excluded: new Set(), depth: 0, valid: true };
}

export function traceFits(trace: LookupTrace): boolean {
  return (
    trace.valid &&
    trace.required.size +
      trace.excluded.size +
      (trace.suffixes?.size ?? 0) +
      (trace.shorterSuffixes?.size ?? 0) <=
      lookupTraceLimit
  );
}

export function requireSuffix(trace: LookupTrace, key: string, length: number) {
  if (length > 0) {
    const suffixes = (trace.suffixes ??= new Map());
    suffixes.set(key, Math.max(suffixes.get(key) ?? 0, length));
  }
}

export function requireShorterSuffix(
  trace: LookupTrace,
  key: string,
  length: number,
) {
  const suffixes = (trace.shorterSuffixes ??= new Map());
  suffixes.set(key, Math.min(suffixes.get(key) ?? Infinity, length));
}

export function absorbTrace(
  trace: LookupTrace,
  child: LookupTrace,
  expansion?: ImportExpansion,
) {
  if (!trace.valid) return;
  if (!child.valid) {
    trace.valid = false;
    return;
  }
  trace.depth = Math.max(trace.depth, child.depth + 1);
  for (const key of child.required) trace.required.add(key);
  for (const key of child.excluded) trace.excluded.add(key);
  for (const [key, length] of child.suffixes ?? noSuffixes)
    requireSuffix(trace, key, length);
  for (const [key, length] of child.shorterSuffixes ?? noSuffixes)
    if (key !== expansion?.key || expansion.length >= length)
      requireShorterSuffix(trace, key, length);
  trace.valid = traceFits(trace);
}

export function traceMatches(
  trace: LookupTrace,
  seen: Set<string>,
  expansions: Map<string, number[]>,
): boolean {
  if (seen.size + trace.depth > lookupDepth) return false;
  for (const key of trace.required) if (!seen.has(key)) return false;
  for (const key of seen) if (trace.excluded.has(key)) return false;
  for (const [key, length] of trace.suffixes ?? noSuffixes) {
    if (expansions.get(key)?.some((active) => active < length)) return false;
  }
  for (const [key, length] of trace.shorterSuffixes ?? noSuffixes) {
    if (!expansions.get(key)?.some((active) => active < length)) return false;
  }
  return true;
}

type Entry<T> = { result: T; cut: boolean; trace: LookupTrace };

export interface LookupMemoLimits {
  /** Distinct lookup keys kept. */
  keys: number;
  /** Variants kept across all keys. */
  variants: number;
  /** Variants kept for one key, which `get` scans in order. */
  keyVariants: number;
}

// Variants share one budget, the worst case of 32 per key, rather than a
// fixed share each. A lookup in a cycle of k mutually dependent lookups (k
// glob imports in one module, whose paths may each be named by the others)
// stores one variant per set of cut ancestors, up to 2^(k-1). A fixed share
// smaller than that evicts variants before they are reused, and every miss
// re-runs the whole cycle.
export const defaultLookupMemoLimits: LookupMemoLimits = {
  keys: 16_384,
  variants: 16_384 * 32,
  keyVariants: 1_024,
};

export interface LookupMemo<T> {
  readonly entries: Map<string, Entry<T>[]>;
  readonly limits: LookupMemoLimits;
  readonly keyVariantLimit: number;
  stored: number;
  /**
   * Keys in the order they were stored, each with the variant list stored
   * for it. A slot is current while `entries` still holds that list, so an
   * eviction finds the oldest key without walking the Map past the slots
   * of keys it already dropped.
   */
  readonly order: [string, Entry<T>[]][];
  /** First slot of `order` that may still be current. */
  head: number;
}

export function createLookupMemo<T>(
  limits: LookupMemoLimits = defaultLookupMemoLimits,
): LookupMemo<T> {
  return {
    entries: new Map(),
    limits,
    keyVariantLimit: Math.min(limits.keyVariants, limits.variants),
    stored: 0,
    order: [],
    head: 0,
  };
}

export function memoGet<T>(
  memo: LookupMemo<T>,
  key: string,
  seen: Set<string>,
  expansions: Map<string, number[]>,
) {
  return memo.entries
    .get(key)
    ?.find((entry) => traceMatches(entry.trace, seen, expansions));
}

export function memoSet<T>(memo: LookupMemo<T>, key: string, entry: Entry<T>) {
  if (memo.keyVariantLimit <= 0 || memo.limits.keys <= 0) return;
  let variants = memo.entries.get(key);
  if (variants?.length === memo.keyVariantLimit) {
    variants.shift();
    memo.stored--;
  }
  if (!variants) {
    if (memo.entries.size === memo.limits.keys) evictOldestKey(memo, key);
    variants = [];
    memo.entries.set(key, variants);
    memo.order.push([key, variants]);
  }
  variants.push(entry);
  memo.stored++;
  while (memo.stored > memo.limits.variants && evictOldestKey(memo, key));
}

export function memoClear<T>(memo: LookupMemo<T>) {
  memo.entries.clear();
  memo.stored = 0;
  memo.order.length = 0;
  memo.head = 0;
}

/** Drops the earliest stored key other than the one being written. */
function evictOldestKey<T>(memo: LookupMemo<T>, keep: string): boolean {
  const { entries, order } = memo;
  let kept: number | undefined;
  for (let i = memo.head; i < order.length; i++) {
    const slot = order[i]!;
    const [key, variants] = slot;
    if (entries.get(key) !== variants) continue;
    if (key === keep) {
      kept = i;
      continue;
    }
    entries.delete(key);
    memo.stored -= variants.length;
    // Every slot before this one is dropped or the kept key's, which stays
    // the oldest: move it here so the next eviction starts past them.
    if (kept !== undefined) order[i] = order[kept]!;
    memo.head = kept === undefined ? i + 1 : i;
    if (memo.head > 1_024 && memo.head * 2 > order.length) {
      order.splice(0, memo.head);
      memo.head = 0;
    }
    return true;
  }
  memo.head = kept ?? order.length;
  return false;
}
