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

/** A package whose build script did not finish, and its checkout folders. */
export interface ScriptGap {
  package: string;
  /** Relative to the project; empty for a package outside the checkout. */
  folders: string[];
  /** What the script said, if it ran and failed (toolchain-script-messages). */
  reason?: string;
  /** How many packages' scripts never started because this one failed. */
  waiting?: number;
  /** It is one of those that never started. */
  waits?: true;
}

export type UnfinishedScript = Pick<
  ScriptGap,
  "package" | "reason" | "waiting"
>;

/** The scripts to name: the failed ones, not those that wait for them. */
export const unfinishedScripts = (
  gaps: readonly ScriptGap[],
): UnfinishedScript[] =>
  gaps
    .filter(({ waits }) => !waits)
    .slice(0, 20)
    .map(({ package: name, reason, waiting }) => ({
      package: name,
      ...(reason ? { reason } : {}),
      ...(waiting ? { waiting } : {}),
    }));

const crateKey = (name: string) => name.replace(/-/g, "_");

/** The gap whose checkout folder holds `path`, if any. */
export const gapOf = (
  gaps: readonly ScriptGap[],
  path: string,
): ScriptGap | undefined =>
  gaps.find((gap) =>
    gap.folders.some(
      (folder) => folder === "" || path.startsWith(`${folder}/`),
    ),
  );

/**
 * Removes every answer that depends on a missing build script output;
 * `gapSymbols` are the graph ids declared in the gaps' checkout files.
 * Returns how many answers were removed.
 */
export function withoutScriptOutputs(
  joined: JoinOutcome,
  gaps: readonly ScriptGap[],
  gapSymbols: ReadonlySet<string>,
): number {
  if (!gaps.length) return 0;
  const crates = new Set(gaps.map((gap) => crateKey(gap.package)));
  // Macro output in a checkout crate does not say which crate it is in.
  const inCheckout = gaps.some((gap) => gap.folders.length);
  const reaches = (entry: TraceEntry) =>
    entry.k === "library"
      ? crates.has(crateKey(entry.crate))
      : entry.k === "item"
        ? gapSymbols.has(entry.id)
        : entry.k === "generated" && inCheckout;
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
