// SPDX-License-Identifier: MIT
/**
 * Code the run's configuration switches off. rust-analyzer does not analyse
 * it, so an occurrence its index has there is no answer. The conditions are
 * those the parser recorded on every item and link; the flags are those the
 * code's package was indexed with.
 */
import { posix } from "node:path";
import type { ParseResult } from "../../types.js";
import { holds } from "./cfg.js";
import type { ScipDocument } from "./scip.js";
import type { PackageBuilds } from "./toolchain-project-file.js";
import {
  openFileText,
  textByte,
  type FileText,
} from "./toolchain-join-text.js";

/**
 * Per file, [startLine, startCol, endLine, endCol] (0-based, UTF-8 columns,
 * as SCIP ranges are).
 */
export type InactiveRanges = Record<string, [number, number, number, number][]>;

export interface ConditionalSource {
  path: string;
  text: string;
  result?: Pick<ParseResult, "symbols" | "links" | "data"> | undefined;
}

/** The package a file belongs to: the deepest folder that holds it. */
export function packageOf<T extends { folder: string }>(
  packages: readonly T[],
  file: string,
): T | undefined {
  let best: T | undefined;
  for (const each of packages)
    if (
      (each.folder === "" || file.startsWith(`${each.folder}/`)) &&
      (!best || each.folder.length > best.folder.length)
    )
      best = each;
  return best;
}

const endOf = (file: FileText): [line: number, column: number] => [
  file.lines.length - 1,
  file.length - file.lines.at(-1)!,
];

/** The files these crate roots reach through their `mod` declarations. */
export function moduleFiles(
  roots: readonly string[],
  sources: ReadonlyMap<string, ConditionalSource>,
): Set<string> {
  const found = new Set<string>();
  const open = [...roots];
  for (let path = open.pop(); path !== undefined; path = open.pop()) {
    if (found.has(path) || !sources.has(path)) continue;
    found.add(path);
    const beside = posix.dirname(path);
    const own =
      roots.includes(path) || posix.basename(path) === "mod.rs"
        ? beside
        : path.replace(/\.rs$/, "");
    for (const { kind, name, data } of sources.get(path)!.result?.symbols ??
      []) {
      const module = (data ?? {}) as Record<string, unknown>;
      if (kind !== "module" || module.inline || module.unit) continue;
      const scope = (
        typeof module.moduleScope === "string" ? module.moduleScope : ""
      ).split("::");
      const child = posix.join(own, ...scope, name);
      open.push(`${child}.rs`, `${child}/mod.rs`);
      if (typeof module.path === "string" && module.path)
        open.push(posix.join(beside, module.path));
    }
  }
  return found;
}

/**
 * The inactive code of these files. A target that needs a feature which is
 * off is not built: all of its code is inactive. A package's tests are indexed beside its
 * other code, so what only the `test` flag decides is active either way.
 */
export function inactiveCode(
  sources: readonly ConditionalSource[],
  packages: readonly PackageBuilds[],
): InactiveRanges {
  const inactive: InactiveRanges = {};
  const byPath = new Map(sources.map((source) => [source.path, source]));
  const roots = (which: "on" | "off") => packages.flatMap((pkg) => pkg[which]);
  const built = roots("off").length
    ? moduleFiles(roots("on"), byPath)
    : new Set<string>();
  const unbuilt = moduleFiles(roots("off"), byPath);
  for (const { path, text, result } of sources) {
    if (unbuilt.has(path) && !built.has(path)) {
      inactive[path] = [[0, 0, ...endOf(openFileText(text))]];
      continue;
    }
    const contexts = (
      result?.data as
        | { attributeContexts?: { sourceConditions?: string[] }[] }
        | undefined
    )?.attributeContexts;
    const flags = contexts?.length
      ? packageOf(packages, path)?.flags
      : undefined;
    if (!flags) continue;
    const plain = new Set(flags);
    plain.delete("test");
    const tested = new Set(plain).add("test");
    const off = contexts!.map(({ sourceConditions = [] }) =>
      [plain, tested].every((set) =>
        sourceConditions.some((condition) => holds(condition, set) === false),
      ),
    );
    if (!off.includes(true)) continue;
    const file = openFileText(text);
    const place = (offset: number): [number, number] => {
      const byte = textByte(file, offset);
      let lo = 0;
      let hi = file.lines.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (file.lines[mid]! <= byte) lo = mid;
        else hi = mid - 1;
      }
      return [lo, byte - file.lines[lo]!];
    };
    const ranges: InactiveRanges[string] = [];
    for (const { data, range } of [...result!.symbols, ...result!.links]) {
      const at = (data as { attributeContext?: number } | undefined)
        ?.attributeContext;
      if (at !== undefined && off[at])
        ranges.push([...place(range.start), ...place(range.end)]);
    }
    if (ranges.length) inactive[path] = merged(ranges);
  }
  return inactive;
}

/** Whether a byte of a file is in code only its package's tests have. */
export function testOnly(
  sources: readonly ConditionalSource[],
  packages: readonly PackageBuilds[],
  path: string,
  at: number,
): boolean {
  const source = sources.find((each) => each.path === path);
  const flags = packageOf(packages, path)?.flags;
  if (!source?.result || !flags) return false;
  const plain = new Set(flags);
  plain.delete("test");
  const file = openFileText(source.text);
  return source.result.symbols.some(({ data, range }) => {
    if (textByte(file, range.start) > at || textByte(file, range.end) <= at)
      return false;
    const { conditions = [] } = (data ?? {}) as { conditions?: string[] };
    return conditions.some((condition) => holds(condition, plain) === false);
  });
}

const before = (a: number, b: number, c: number, d: number) =>
  a < c || (a === c && b < d);

/** The same places as ranges in order, none touching another. */
function merged(ranges: InactiveRanges[string]): InactiveRanges[string] {
  const out: InactiveRanges[string] = [];
  for (const range of [...ranges].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = out.at(-1);
    if (!last || before(last[2], last[3], range[0], range[1]))
      out.push([...range]);
    else if (before(last[2], last[3], range[2], range[3]))
      [last[2], last[3]] = [range[2], range[3]];
  }
  return out;
}

/**
 * The index as inactive code leaves it: no definition there counts, and a
 * use there is marked, for the analysis to say if its answer stands
 * (index-switched-off.ts).
 */
export function markInactive(
  documents: ScipDocument[],
  inactive: InactiveRanges,
): ScipDocument[] {
  return documents.map((doc) => {
    if (!inactive[doc.path]) return doc;
    const ranges = merged(inactive[doc.path]!);
    const within = ([line, col]: readonly number[]) => {
      // The last range that starts at or before the occurrence.
      let lo = 0;
      let hi = ranges.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (before(line!, col!, ranges[mid]![0], ranges[mid]![1])) hi = mid;
        else lo = mid + 1;
      }
      const found = ranges[lo - 1];
      return !!found && before(line!, col!, found[2], found[3]);
    };
    return {
      ...doc,
      inactive: ranges,
      occurrences: doc.occurrences.flatMap((occurrence) =>
        !within(occurrence.range)
          ? [occurrence]
          : occurrence.roles & 1
            ? []
            : [{ ...occurrence, inactive: true as const }],
      ),
    };
  });
}
