// SPDX-License-Identifier: MIT

// An incomplete lookup can replay only while its cycle tests give the same
// answers. A trace records the ancestor tests the evaluation actually used.
const reusableEntries = 16_384;
const reusableVariants = 32;
// Recorded tests per trace. A larger trace costs matching time and memory: an
// answer that exceeds it is recomputed, never reused. Workspaces whose
// cfg-gated glob cycles revisit one module under many condition sets need
// traces beyond a few hundred tests to reuse answers at all.
export const lookupTraceLimit = 4_096;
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

  fits(): boolean {
    return (
      this.valid &&
      this.required.size +
        this.excluded.size +
        (this.suffixes?.size ?? 0) +
        (this.shorterSuffixes?.size ?? 0) <=
        lookupTraceLimit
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

export class LookupMemo<T> {
  private readonly entries = new Map<string, Entry<T>[]>();

  get(key: string, seen: Set<string>, expansions: Map<string, number[]>) {
    return this.entries
      .get(key)
      ?.find((entry) => entry.trace.matches(seen, expansions));
  }

  set(key: string, entry: Entry<T>) {
    const variants = this.entries.get(key);
    if (variants) {
      if (variants.length === reusableVariants) variants.shift();
      variants.push(entry);
    } else {
      if (this.entries.size === reusableEntries)
        this.entries.delete(this.entries.keys().next().value!);
      this.entries.set(key, [entry]);
    }
  }

  clear() {
    this.entries.clear();
  }
}
