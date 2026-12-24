// SPDX-License-Identifier: MIT
/**
 * A build script that did not finish (a `-sys` crate whose system library
 * is missing) leaves only its own package's output missing: the items it
 * generates into OUT_DIR, the files `include!` reads from there, and the
 * cfgs and environment it sets all apply to that package alone. A dependent
 * whose own script reads that output (`links` metadata) cannot run either,
 * so Cargo leaves it unfinished too and it is listed as well.
 * rust-analyzer still indexes everything else, so an answer is withheld
 * only when its file is in such a package, or its target or trace (every
 * binding its site passes through) is in one.
 */
import type { JoinOutcome, TraceEntry } from "./toolchain-join.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

/** A package whose build script did not finish, and its checkout folders. */
export interface ScriptGap {
  package: string;
  /** Relative to the project; empty for a package outside the checkout. */
  folders: string[];
  /** Folders of other packages in those. */
  below?: string[];
}

const crateKey = (name: string) => name.replace(/-/g, "_");

/** A run's gaps, and the packages Cargo names in the checkout, where the run
 * kept them (a kept index may be from before `below`). */
interface RunGaps {
  scriptGaps: readonly ScriptGap[];
  builds?: readonly Pick<PackageBuilds, "folder" | "crates">[] | undefined;
}

/**
 * The gap a file is in, if any: a file belongs to the nearest package that
 * holds it, so one below a package without its script's output is not in it.
 */
export function gapsByFile({
  scriptGaps,
  builds = [],
}: RunGaps): (path: string) => ScriptGap | undefined {
  const packages = new Map<string, ScriptGap | undefined>(
    builds.map(({ folder }) => [folder, undefined]),
  );
  for (const { below = [] } of scriptGaps)
    for (const folder of below) packages.set(folder, undefined);
  for (const gap of scriptGaps)
    for (const folder of gap.folders) packages.set(folder, gap);
  return (path) => {
    for (let folder = path; folder; ) {
      folder = folder.slice(0, Math.max(folder.lastIndexOf("/"), 0));
      if (packages.has(folder)) return packages.get(folder);
    }
    return undefined;
  };
}

/**
 * Removes every answer that depends on a missing build script output;
 * `gapSymbols` are the graph ids declared in the gaps' checkout files.
 * Returns how many answers were removed.
 */
export function withoutScriptOutputs(
  joined: JoinOutcome,
  { scriptGaps: gaps, builds = [] }: RunGaps,
  gapSymbols: ReadonlySet<string>,
): number {
  if (!gaps.length) return 0;
  const crates = new Set(gaps.map((gap) => crateKey(gap.package)));
  // Macro output counts by the crate it is in; one that is not told, or that
  // a package with a gap has too, may be that package's.
  const inCheckout = gaps.some((gap) => gap.folders.length);
  const gapFolders = new Set(gaps.flatMap((gap) => gap.folders));
  const whole = new Set<string>();
  const unfinished = new Set<string>();
  for (const { folder, crates = {} } of builds)
    for (const [crate, home] of Object.entries(crates))
      if (home === folder)
        (gapFolders.has(folder) ? unfinished : whole).add(crate);
  const generatedInGap = (crate: string | undefined) =>
    inCheckout &&
    (crate === undefined || !whole.has(crate) || unfinished.has(crate));
  const reaches = (entry: TraceEntry) =>
    entry.k === "library"
      ? crates.has(crateKey(entry.crate))
      : entry.k === "item"
        ? gapSymbols.has(entry.id)
        : entry.k === "generated" && generatedInGap(entry.crate);
  const affected = (file: string, index: number) => {
    const trace = joined.traces.get(file)?.get(index);
    if (!trace) return true;
    const entries =
      trace.entries ??
      joined.functionTraces
        .get(trace.enclosing ?? "")
        ?.entries.slice(0, trace.upTo);
    return !entries || entries.some(reaches);
  };
  let removed = 0;
  for (const [file, group] of joined.answers)
    for (const [index, target] of group)
      if (gapSymbols.has(target) || affected(file, index)) {
        group.delete(index);
        joined.localAnswers.get(file)?.delete(index);
        removed++;
      }
  for (const [file, group] of joined.libraryAnswers)
    for (const [index, key] of group)
      if (crates.has(crateKey(key.unit)) || affected(file, index)) {
        group.delete(index);
        removed++;
      }
  return removed;
}
