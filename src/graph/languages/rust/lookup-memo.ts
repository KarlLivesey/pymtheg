// SPDX-License-Identifier: MIT

// An incomplete lookup can replay only while its cycle tests give the same
// answers. A trace records the ancestor tests the evaluation actually used.
// Recorded tests per trace. A larger trace costs matching time and memory: an
// answer that exceeds it is recomputed, never reused. Workspaces whose
// cfg-gated glob cycles revisit one module under many condition sets need
// traces beyond a few hundred tests to reuse answers at all.
export const lookupTraceLimit = 4_096;
// The early macro lookups can visit longer re-export cycles. Their memo is
// cleared before lookup facts become final, so the larger traces stay in that
// phase. The Polars provenance trace exceeded 8,192 recorded tests.
export const earlyLookupTraceLimit = 16_384;
const noSuffixes: readonly (readonly [string, number])[] = [];
export const lookupDepth = 128;
export type ImportExpansion = { key: string; length: number };

export class LookupTrace {
  readonly required = new Set<string>();
  readonly excluded = new Set<string>();
  private suffixes?: Map<string, number>;
  private shorterSuffixes?: Map<string, number>;
  depth = 0;
  valid = true;

  constructor(private readonly limit = lookupTraceLimit) {}

  fits(): boolean {
    return (
      this.valid &&
      this.required.size +
        this.excluded.size +
        (this.suffixes?.size ?? 0) +
        (this.shorterSuffixes?.size ?? 0) <=
        this.limit
    );
  }

  requireSuffix(key: string, length: number) {
    if (length > 0) {
      const suffixes = (this.suffixes ??= new Map());
      suffixes.set(key, Math.max(suffixes.get(key) ?? 0, length));
    }
  }

  requireShorterSuffix(key: string, length: number) {
    const suffixes = (this.shorterSuffixes ??= new Map());
    suffixes.set(key, Math.min(suffixes.get(key) ?? Infinity, length));
  }

  absorb(child: LookupTrace, expansion?: ImportExpansion) {
    if (!this.valid) return;
    if (!child.valid) {
      this.valid = false;
      return;
    }
    this.depth = Math.max(this.depth, child.depth + 1);
    for (const key of child.required) this.required.add(key);
    for (const key of child.excluded) this.excluded.add(key);
    for (const [key, length] of child.suffixes ?? noSuffixes)
      this.requireSuffix(key, length);
    for (const [key, length] of child.shorterSuffixes ?? noSuffixes)
      if (key !== expansion?.key || expansion.length >= length)
        this.requireShorterSuffix(key, length);
    this.valid = this.fits();
  }

  matches(seen: Set<string>, expansions: Map<string, number[]>): boolean {
    if (seen.size + this.depth > lookupDepth) return false;
    for (const key of this.required) if (!seen.has(key)) return false;
    for (const key of seen) if (this.excluded.has(key)) return false;
    for (const [key, length] of this.suffixes ?? noSuffixes) {
      if (expansions.get(key)?.some((active) => active < length)) return false;
    }
    for (const [key, length] of this.shorterSuffixes ?? noSuffixes) {
      if (!expansions.get(key)?.some((active) => active < length)) return false;
    }
    return true;
  }
}

type Entry<T> = { result: T; cut: boolean; trace: LookupTrace };
type Cached<T> = { entry: Entry<T>; revision: number; order: number };
type AncestorGroups<T> = Map<string | undefined, Set<Cached<T>>>;
type Variants<T> = {
  ordered: Cached<T>[];
  revision: number;
  groups: AncestorGroups<T> | undefined;
};

// The first required ancestor is a necessary condition for replay. An
// empty requirement goes in the group that every lookup can consider.
const requiredAncestor = <T>(entry: Cached<T>): string | undefined =>
  entry.entry.trace.required.values().next().value;

function groupVariant<T>(groups: AncestorGroups<T>, item: Cached<T>) {
  const ancestor = requiredAncestor(item);
  let group = groups.get(ancestor);
  if (!group) groups.set(ancestor, (group = new Set()));
  group.add(item);
}

function firstGroupedMatch<T>(
  groups: AncestorGroups<T>,
  seen: Set<string>,
  expansions: Map<string, number[]>,
): Entry<T> | undefined {
  let first: Cached<T> | undefined;
  const consider = (group: ReadonlySet<Cached<T>> | undefined) => {
    if (!group) return;
    for (const candidate of group) {
      if (first && candidate.order >= first.order) break;
      if (candidate.entry.trace.matches(seen, expansions)) {
        first = candidate;
        break;
      }
    }
  };
  if (groups.size <= seen.size + 1) {
    for (const [ancestor, group] of groups)
      if (ancestor === undefined || seen.has(ancestor)) consider(group);
  } else {
    consider(groups.get(undefined));
    for (const ancestor of seen) consider(groups.get(ancestor));
  }
  return first?.entry;
}

const ancestorIndexThreshold = 24;

// Keep recent guard changes so an unrelated lookup can retain its trace.
export const lookupInvalidationWindow = 64;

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

export class LookupMemo<T> {
  private readonly entries = new Map<string, Variants<T>>();
  private readonly changedGuards = new Array<string | undefined>(
    lookupInvalidationWindow,
  );
  private revision = 0;
  private stored = 0;
  private nextOrder = 0;

  constructor(
    private readonly limits: LookupMemoLimits = defaultLookupMemoLimits,
  ) {}

  get(key: string, seen: Set<string>, expansions: Map<string, number[]>) {
    const bucket = this.entries.get(key);
    if (bucket?.groups && bucket.revision === this.revision)
      return firstGroupedMatch(bucket.groups, seen, expansions);
    // Refreshing candidates after an invalidation can advance their
    // revision even when a trace misses. Keep the original scan order
    // while those refreshes matter.
    return bucket?.ordered.find(
      (cached) =>
        this.fresh(cached) && cached.entry.trace.matches(seen, expansions),
    )?.entry;
  }

  set(key: string, entry: Entry<T>) {
    let bucket = this.entries.get(key);
    if (!bucket) {
      if (this.entries.size === this.limits.keys) this.evictOldestKey(key);
      bucket = { ordered: [], revision: this.revision, groups: undefined };
      this.entries.set(key, bucket);
    }
    if (bucket.revision !== this.revision) bucket.groups = undefined;
    const { ordered } = bucket;
    if (ordered.length === this.limits.keyVariants) {
      const removed = ordered.shift()!;
      const groups = bucket.groups;
      if (groups) {
        const ancestor = requiredAncestor(removed);
        const group = groups.get(ancestor)!;
        group.delete(removed);
        if (!group.size) groups.delete(ancestor);
      }
      this.stored--;
    }
    const item = { entry, revision: this.revision, order: this.nextOrder++ };
    ordered.push(item);
    if (bucket.groups) groupVariant(bucket.groups, item);
    else if (
      ordered.length === ancestorIndexThreshold &&
      ordered.every((variant) => variant.revision === this.revision)
    ) {
      bucket.groups = new Map();
      bucket.revision = this.revision;
      for (const variant of ordered) groupVariant(bucket.groups, variant);
    }
    this.stored++;
    while (this.stored > this.limits.variants && this.evictOldestKey(key));
  }

  /** A context-free lookup now answers this guard ahead of any cycle cut. */
  invalidate(guard: string) {
    this.changedGuards[this.revision % lookupInvalidationWindow] = guard;
    this.revision++;
  }

  clear() {
    this.entries.clear();
    this.changedGuards.fill(undefined);
    this.revision = 0;
    this.stored = 0;
    this.nextOrder = 0;
  }

  private fresh(cached: Cached<T>): boolean {
    if (this.revision - cached.revision > lookupInvalidationWindow)
      return false;
    const { required, excluded } = cached.entry.trace;
    for (let revision = cached.revision; revision < this.revision; revision++) {
      const guard = this.changedGuards[revision % lookupInvalidationWindow];
      if (guard !== undefined && (required.has(guard) || excluded.has(guard)))
        return false;
    }
    cached.revision = this.revision;
    return true;
  }

  /** Drops the earliest stored key other than the one being written. */
  private evictOldestKey(keep: string): boolean {
    for (const [key, bucket] of this.entries) {
      if (key === keep) continue;
      this.entries.delete(key);
      this.stored -= bucket.ordered.length;
      return true;
    }
    return false;
  }
}
