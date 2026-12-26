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
import { dirname } from "node:path";
import { addToGroup } from "../../../shared/groups.js";
import { parseSymbol } from "./scip.js";
import type { Metadata } from "./toolchain-cargo.js";
import type { AnalyzerRun } from "./toolchain.js";
import type { JoinOutcome, TraceEntry } from "./toolchain-join.js";

/** A package whose build script did not finish, and its checkout folders. */
export interface ScriptGap {
  package: string;
  /** Relative to the project; empty for a package outside the checkout. */
  folders: string[];
  /** The folders below those of packages that are apart (`foldersApart`). */
  apart?: string[];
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

const holds = (folder: string, path: string) =>
  folder === "" || path.startsWith(`${folder}/`);

/**
 * The folders of the packages that do not reach this one by a dependency of any
 * kind: what a script would have given cannot change what they mean. In one
 * that does, a type can be another one without a trace of it.
 */
export function foldersApart(
  { packages, resolve }: Metadata,
  failed: string,
): string[] {
  if (!resolve) return [];
  const users = new Map<string, string[]>();
  for (const { id, deps } of resolve.nodes)
    for (const { pkg } of deps) addToGroup(users, pkg, id);
  const reaching = new Set(
    packages.flatMap(({ id, name }) => (name === failed ? [id] : [])),
  );
  for (const id of reaching)
    for (const user of users.get(id) ?? []) reaching.add(user);
  return packages.flatMap(({ id, manifest_path: manifest }) =>
    manifest && !reaching.has(id) ? [dirname(manifest)] : [],
  );
}

/**
 * The gap a file is in, if any. A package holds the folders of those below it,
 * as one at the root does: their files are in its gap too, but for those of a
 * package that is apart from it. It has a file in any case that
 * rust-analyzer has in it, from whatever folder.
 */
export function gapsByFile({
  scriptGaps,
  builds,
  documents,
}: Pick<AnalyzerRun, "scriptGaps" | "builds" | "documents">): (
  path: string,
) => ScriptGap | undefined {
  if (!scriptGaps.length) return () => undefined;
  const packages = (builds ?? [])
    .map(({ folder }) => folder)
    .sort((a, b) => b.length - a.length);
  const byCrate = new Map(
    scriptGaps.map((gap) => [crateKey(gap.package), gap]),
  );
  const compiled = new Map<string, ScriptGap>();
  for (const { path, occurrences } of documents)
    for (const { roles, symbol } of occurrences) {
      if (!(roles & 1) || symbol.startsWith("local ")) continue;
      const gap = byCrate.get(crateKey(parseSymbol(symbol).crate));
      if (gap?.folders.length) compiled.set(path, gap);
      break;
    }
  return (path) => {
    const own = packages.find((folder) => holds(folder, path));
    return (
      compiled.get(path) ??
      scriptGaps.find(
        ({ folders, apart }) =>
          folders.some((folder) => holds(folder, path)) &&
          !(own !== undefined && apart?.includes(own)),
      )
    );
  };
}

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
