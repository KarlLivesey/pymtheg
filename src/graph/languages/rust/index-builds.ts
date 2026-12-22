// SPDX-License-Identifier: MIT
/**
 * An answer names an item in the one configuration rust-analyzer indexed.
 * Cargo may build the same package more than once: with and without `test`,
 * and with other features for a build script than for the program. So an
 * answer stands only when the item, and the `use` that brought it, are there
 * in every build the place is in. A place in another package only ever meets
 * a package built without `test`.
 */
import type { AnalyzedFile, Json } from "../../types.js";
import { valueOf } from "./cfg.js";
import { inScopeChain, type SelectionFacts } from "./index-selection-facts.js";
import {
  importSelects,
  type Entry,
  type FunctionTraces,
} from "./index-selection.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

type Link = AnalyzedFile["result"]["links"][number];

/** One build of a package; without flags only `test` is known. */
interface Build {
  flags: ReadonlySet<string>;
  known: boolean;
}

export interface Builds {
  packages: readonly { folder: string; builds: Build[] }[];
}

export const openBuilds = (
  packages: readonly PackageBuilds[] = [],
): Builds => ({
  packages: packages.map(({ folder, flags, units }) => ({
    folder,
    builds: (units ?? [flags]).map((each) => ({
      flags: new Set(each),
      known: true,
    })),
  })),
});

const UNKNOWN: Build[] = [{ flags: new Set(), known: false }];

/** The package a file belongs to: the deepest folder that holds it. */
function packageOf({ packages }: Builds, file: string) {
  let best: Builds["packages"][number] | undefined;
  for (const each of packages)
    if (
      (each.folder === "" || file.startsWith(`${each.folder}/`)) &&
      (!best || each.folder.length > best.folder.length)
    )
      best = each;
  return best;
}

/** Whether conditions decide between the builds a place is in. */
function placeIn(all: Builds, file: string, conditions: readonly string[]) {
  const home = packageOf(all, file);
  const value = (each: readonly string[], build: Build, test: boolean) =>
    valueOf(each, build.flags, test, build.known);
  return (theirs: readonly string[], where: string): boolean => {
    if (!theirs.length) return false;
    const there = packageOf(all, where);
    const seen = new Set<boolean | undefined>();
    for (const build of there?.builds ?? UNKNOWN)
      for (const test of [false, true]) {
        if (test && there !== home) continue;
        if (there === home && value(conditions, build, test) === false)
          continue;
        seen.add(value(theirs, build, test));
      }
    return seen.size > 1 || seen.has(false);
  };
}

/** Whether what an answer names is there in only some of those builds. */
export function differsByBuild(
  selection: SelectionFacts,
  builds: Builds,
  functionTraces: FunctionTraces,
  file: string,
  link: Link,
  rest: Record<string, Json>,
  /** The conditions of the module the file is. */
  module: readonly string[],
  tcTrace: Json | undefined,
  target: string | undefined,
): boolean {
  const trace = (tcTrace ?? {}) as {
    receiver?: boolean;
    enclosing?: string;
    functionKey?: string;
    upTo?: number;
    entries?: Entry[];
  };
  const site = [...((rest.conditions ?? []) as Json[]).map(String), ...module];
  const decides = placeIn(builds, file, site);
  const entries = trace.receiver
    ? ((functionTraces?.[
        trace.functionKey ?? trace.enclosing ?? ""
      ]?.entries.slice(0, trace.upTo) ?? []) as Entry[])
    : (trace.entries ?? []);
  const items = [
    ...entries.filter((entry) => entry.k === "item"),
    ...(target ? [{ k: "item" as const, id: target }] : []),
  ];
  if (
    items.some(({ id }) => {
      const fact = selection.symbolFact.get(id);
      return (
        !!fact &&
        decides(
          [...fact.conditions, ...(selection.moduleChain.get(id) ?? [])],
          fact.file,
        )
      );
    })
  )
    return true;
  const scope = typeof rest.scope === "string" ? rest.scope : "";
  const written =
    typeof rest.pathSyntax === "string" ? rest.pathSyntax : link.targetName;
  const first = /^\s*(?:r#)?([\w$]+)/.exec(written)?.[1];
  return (
    (selection.importsByFile.get(file) ?? []).some(
      (use) =>
        !use.glob &&
        use.name === first &&
        inScopeChain(use.scope, scope) &&
        decides(use.conditions, file),
    ) || importSelects(selection, items, file, scope, decides)
  );
}
