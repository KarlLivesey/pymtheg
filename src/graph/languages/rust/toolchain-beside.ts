// SPDX-License-Identifier: MIT
/**
 * The project's own items as a package below the root sees them. Such a
 * package builds the project's crates itself, with the features it asks for,
 * and rust-analyzer names an item by crate, version and path only. So a crate
 * is the project's by the folder Cargo has it from, and an item is the one
 * whose conditions hold in the build of that package, not in the root's.
 */
import { fileFacts } from "../../identity.js";
import type { GraphFile } from "../../types.js";
import { valueOf } from "./cfg.js";
import { parseSymbol } from "./scip.js";
import type { JoinOutcome } from "./toolchain-join.js";
import type { PackageBuilds } from "./toolchain-project-file.js";

type Build = Pick<
  PackageBuilds,
  "folder" | "name" | "version" | "flags" | "built"
>;
interface Conditioned {
  conditions?: string[];
  macroConditions?: string[];
  macroUnread?: boolean;
  pathAlternatives?: unknown[];
}

const inside = (path: string, folder: string) =>
  folder === "" || path.startsWith(`${folder}/`);
const alike = (a: readonly string[], b: readonly string[]) =>
  [...new Set(a)].sort().join("\0") === [...new Set(b)].sort().join("\0");

export function openBeside(
  projectId: string,
  root: {
    builds: readonly Build[];
    files: readonly GraphFile[];
    /** The conditions of the modules a file is in (fileConditions). */
    conditions: ReadonlyMap<string, readonly string[]>;
    declared: JoinOutcome["declared"];
  },
  /** The crates of the package's run, by their folders in the checkout. */
  builds: readonly Build[],
) {
  const byPath = new Map(root.files.map((file) => [file.path, file]));
  // Which file such a module is depends on a condition that is not read here.
  const chosenByCondition = root.files.some((file) =>
    file.result.symbols.some(
      ({ data }) => (data as Conditioned | undefined)?.pathAlternatives?.length,
    ),
  );
  const ids = new Map<string, readonly string[]>();
  const idsOf = (file: GraphFile) => {
    let known = ids.get(file.path);
    if (!known)
      ids.set(
        file.path,
        (known = fileFacts(projectId, file).symbols.map(({ id }) => id)),
      );
    return known;
  };
  return (symbol: string): { id: string } | { why: string } => {
    const { crate, version } = parseSymbol(symbol);
    const asked = builds.filter(
      (each) => each.name === crate && each.version === version,
    );
    const [build] = asked;
    const own = root.builds.find(({ folder }) => folder === build?.folder);
    if (asked.length !== 1 || !build || !own) return { why: "another-crate" };
    const place = root.declared(symbol);
    const file = place && byPath.get(place.path);
    if (!file || !inside(file.path, build.folder))
      return { why: "not-declared" };
    const units = build.built?.length ? build.built : [build.flags];
    const same = units.every((unit) => alike(unit, own.flags));
    const outer = root.conditions.get(file.path) ?? [];
    /** Whether every unit has the item; a dependency is built without `test`. */
    const there = ({ data }: GraphFile["result"]["symbols"][number]) => {
      const {
        conditions = [],
        macroConditions = [],
        macroUnread,
      } = (data ?? {}) as Conditioned;
      const all = [...outer, ...conditions, ...macroConditions];
      const answers = units.map((unit) =>
        valueOf(all, new Set(unit), false, () => false),
      );
      if (answers.includes(false)) return false;
      return macroUnread || chosenByCondition || answers.includes(undefined)
        ? undefined
        : true;
    };
    const { symbols } = file.result;
    const at = idsOf(file).indexOf(place.id);
    const named = symbols[at];
    if (!named) return { why: "not-declared" };
    const answer = there(named);
    if (answer ?? same) return { id: place.id };
    if (answer === undefined) return { why: "another-build" };
    const twins = symbols.flatMap((each, i) =>
      i !== at && each.identity === named.identity && there(each) ? [i] : [],
    );
    return twins.length === 1
      ? { id: idsOf(file)[twins[0]!]! }
      : { why: "another-build" };
  };
}

/** How the builds of the project's crates differ from the root's, for the
 * configuration that an answer records. */
export const otherFeatures = (
  root: readonly Build[],
  builds: readonly Build[],
): string =>
  builds
    .flatMap(({ name, folder, flags }) => {
      const own = root.find((each) => each.folder === folder)?.flags;
      if (!own || alike(own, flags)) return [];
      const only = (a: readonly string[], b: readonly string[], sign: string) =>
        a.filter((flag) => !b.includes(flag)).map((flag) => sign + flag);
      return [
        `${name} with ${[...only(flags, own, "+"), ...only(own, flags, "-")].sort().join(" ")}`,
      ];
    })
    .sort()
    .join(", ");
