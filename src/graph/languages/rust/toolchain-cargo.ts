// SPDX-License-Identifier: MIT
/**
 * C-43: what `cargo metadata` and `cargo tree` say about the project: the
 * proc macros and library roots, the build units the configuration needs,
 * and the one selected binary of a selected manifest.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, sep } from "node:path";
import type { ExpectedUnits } from "./cargo-units.js";
import type { SelectedTarget } from "./toolchain-join.js";
import { checkoutRelative, confinedFile } from "./toolchain-prepare.js";

export interface CargoFacts {
  /** Package names whose library is a proc macro. */
  procMacroPackages: string[];
  /** Proc-macro target names (crate names) of every listed package. */
  procMacroTargets: string[];
  /** Workspace library roots under the project, relative. */
  libraryRoots: string[];
  /**
   * `name version` keys more than one package has (a checkout package and
   * a registry one of the same name and version): SCIP names both the same
   * way, so an answer under that key cannot say which (Sol review of
   * 3d7fe37e, item 1).
   */
  ambiguousCrates?: string[];
  selected?: SelectedTarget;
  /**
   * Each workspace member's folder (relative; "" for the root) and the
   * names of every package it depends on through any edge, itself included.
   */
  members?: { dir: string; uses: string[] }[];
}

export interface MetadataTarget {
  kind: string[];
  name: string;
  src_path: string;
  "required-features"?: string[];
  test?: boolean;
}
export interface Metadata {
  packages: {
    id: string;
    name: string;
    version?: string;
    manifest_path?: string;
    source?: string | null;
    targets: MetadataTarget[];
  }[];
  workspace_members: string[];
  workspace_root?: string;
  resolve?: {
    root?: string | null;
    nodes: {
      id: string;
      deps: {
        pkg: string;
        dep_kinds?: { kind: string | null }[];
      }[];
    }[];
  } | null;
}

/** This slice only offers links from the one dependency-free binary root. */
export function selectedBinary(
  metadata: Metadata,
  project: string,
  manifest: string,
  sources: ReadonlyMap<string, string>,
): SelectedTarget | undefined {
  const [pkg] = metadata.packages;
  const [target] = pkg?.targets ?? [];
  const cwd = join(project, posix.dirname(manifest));
  const graph = metadata.resolve;
  if (
    !pkg?.name ||
    !pkg.version ||
    pkg.source !== null ||
    metadata.packages.length !== 1 ||
    metadata.workspace_root !== cwd ||
    metadata.workspace_members.length !== 1 ||
    metadata.workspace_members[0] !== pkg.id ||
    pkg.manifest_path !== join(project, manifest) ||
    graph?.root !== pkg.id ||
    graph.nodes.length !== 1 ||
    graph.nodes[0]?.id !== pkg.id ||
    graph.nodes[0].deps.length !== 0 ||
    pkg.targets.length !== 1 ||
    !target?.name ||
    target.kind.length !== 1 ||
    target.kind[0] !== "bin" ||
    target["required-features"]?.length
  )
    return;
  const document = relative(cwd, target.src_path).split(sep).join("/");
  const source = posix.join(posix.dirname(manifest), document);
  const text = sources.get(source);
  if (
    !checkoutRelative(document) ||
    text === undefined ||
    target.src_path !== join(project, source) ||
    !confinedFile(target.src_path) ||
    readFileSync(target.src_path, "utf8") !== text
  )
    return;
  // A binary root under another package is outside this slice.
  for (let dir = dirname(target.src_path); dir !== cwd; dir = dirname(dir))
    if (existsSync(join(dir, "Cargo.toml"))) return;
  return {
    document,
    source,
    package: pkg.name,
    version: pkg.version,
    name: target.name,
  };
}

/** Cargo check emits the actual source inputs of the normal and test builds. */
export function capturedBinaryInputs(
  targetDir: string,
  host: string,
  project: string,
  cwd: string,
  binary: SelectedTarget,
  sources: ReadonlyMap<string, string>,
): boolean {
  const dir = join(targetDir, host, "debug", "deps");
  try {
    const prefix = `${binary.name.replace(/-/g, "_")}-`;
    const depInfo = readdirSync(dir).filter(
      (path) => path.startsWith(prefix) && path.endsWith(".d"),
    );
    return (
      depInfo.length > 0 &&
      depInfo.every((path) => {
        const rule =
          readFileSync(join(dir, path), "utf8").split("\n", 1)[0] ?? "";
        const separator = rule.indexOf(": ");
        if (separator < 0) return false;
        const files = rule
          .slice(separator + 2)
          .trim()
          .split(/ +/);
        if (!files.includes(binary.document)) return false;
        return files.every((file) => {
          if (!checkoutRelative(file)) return false;
          const absolute = join(cwd, file);
          const source = relative(project, absolute).split(sep).join("/");
          return (
            confinedFile(absolute) &&
            sources.get(source) === readFileSync(absolute, "utf8")
          );
        });
      })
    );
  } catch {
    return false;
  }
}

/**
 * C-43 review: every build script and proc macro the configuration needs.
 * The packages are those `cargo tree` lists for the workspace and target
 * with normal, build and dev edges (`built`, as `name version`): cargo's own
 * feature resolution, as the check rust-analyzer runs, with dev-dependencies
 * only for the members. `cargo metadata`'s resolve is wider: it lists
 * optional dependencies that no enabled feature turns on (jiff's `defmt` on
 * actix-web), and used alone it called that pin partial. Without `built`,
 * the resolve is walked from the members (normal and build edges, and the
 * members' dev edges), which errs towards `partial`. Each unit must have
 * finished, so a unit cargo never attempted (its dependency failed) is
 * missed no more than a unit that failed.
 */
export function expectedUnits(
  metadata: Metadata,
  built?: ReadonlySet<string>,
): ExpectedUnits | undefined {
  if (built) {
    const units: ExpectedUnits = { units: [], root: metadata.workspace_root };
    for (const pkg of metadata.packages)
      if (built.has(`${pkg.name} ${pkg.version}`)) countUnits(pkg, units);
    return units;
  }
  if (!metadata.resolve) return undefined;
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const members = new Set(metadata.workspace_members);
  const needed = new Set<string>();
  const stack = [...members];
  while (stack.length) {
    const id = stack.pop()!;
    if (needed.has(id)) continue;
    needed.add(id);
    for (const dep of nodes.get(id)?.deps ?? []) {
      const kinds = dep.dep_kinds?.length
        ? dep.dep_kinds.map((k) => k.kind)
        : [null];
      if (
        kinds.some(
          (kind) =>
            kind === null ||
            kind === "build" ||
            (kind === "dev" && members.has(id)),
        )
      )
        stack.push(dep.pkg);
    }
  }
  const units: ExpectedUnits = { units: [], root: metadata.workspace_root };
  for (const pkg of metadata.packages)
    if (needed.has(pkg.id)) countUnits(pkg, units);
  return units;
}

function countUnits(pkg: Metadata["packages"][number], units: ExpectedUnits) {
  for (const target of pkg.targets) {
    const unit = {
      package: pkg.name,
      crate: target.name.replace(/-/g, "_"),
      src: target.src_path,
    };
    if (target.kind.includes("custom-build"))
      units.units.push({ kind: "script", ...unit });
    if (target.kind.includes("proc-macro"))
      units.units.push({ kind: "macro", ...unit });
  }
}

/** The packages in `cargo tree`'s output (`--prefix none --format {p}`), as `name version`. */
export function treePackages(output: string): Set<string> {
  const out = new Set<string>();
  for (const line of output.split("\n")) {
    const match = /^(\S+) v(\S+)/.exec(line.trim());
    if (match) out.add(`${match[1]} ${match[2]}`);
  }
  return out;
}

/** What `cargo metadata` says about the packages, for the gates and partial detection. */
export function cargoFacts(metadata: Metadata, project: string): CargoFacts {
  const members = new Set(metadata.workspace_members);
  const procMacroPackages = new Set<string>();
  const procMacroTargets = new Set<string>();
  const libraryRoots = new Set<string>();
  for (const pkg of metadata.packages) {
    for (const target of pkg.targets) {
      if (target.kind.includes("proc-macro")) {
        procMacroPackages.add(pkg.name);
        procMacroTargets.add(target.name.replace(/-/g, "_"));
      }
      if (
        members.has(pkg.id) &&
        (target.kind.includes("lib") || target.kind.includes("proc-macro")) &&
        target.src_path.startsWith(project + "/")
      )
        libraryRoots.add(target.src_path.slice(project.length + 1));
    }
  }
  const sorted = (set: Set<string>) => [...set].sort();
  const keys = new Map<string, number>();
  for (const pkg of metadata.packages) {
    const key = `${pkg.name} ${pkg.version ?? ""}`;
    keys.set(key, (keys.get(key) ?? 0) + 1);
  }
  return {
    members: memberUses(metadata, project),
    procMacroPackages: sorted(procMacroPackages),
    procMacroTargets: sorted(procMacroTargets),
    libraryRoots: sorted(libraryRoots),
    ambiguousCrates: [...keys]
      .filter(([, n]) => n > 1)
      .map(([key]) => key)
      .sort(),
  };
}

/** CargoFacts.members: what each workspace member reaches in the resolve. */
function memberUses(
  metadata: Metadata,
  project: string,
): NonNullable<CargoFacts["members"]> {
  const nodes = new Map(
    (metadata.resolve?.nodes ?? []).map((node) => [node.id, node]),
  );
  const names = new Map(metadata.packages.map((pkg) => [pkg.id, pkg.name]));
  const members: NonNullable<CargoFacts["members"]> = [];
  for (const pkg of metadata.packages) {
    if (!metadata.workspace_members.includes(pkg.id) || !pkg.manifest_path)
      continue;
    const dir = posix.dirname(pkg.manifest_path);
    if (dir !== project && !dir.startsWith(project + "/")) continue;
    const seen = new Set<string>();
    const stack = [pkg.id];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const dep of nodes.get(id)?.deps ?? []) stack.push(dep.pkg);
    }
    members.push({
      dir: dir === project ? "" : dir.slice(project.length + 1),
      uses: [...new Set([...seen].map((id) => names.get(id) ?? id))].sort(),
    });
  }
  return members;
}

/**
 * Rust files whose answers a build script that did not finish may change:
 * every file of a member that depends on that package, and every file in
 * no member. With why, by path.
 */
export function failedScriptFiles(
  paths: readonly string[],
  members: CargoFacts["members"],
  failed: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!failed.length) return out;
  for (const path of paths) {
    const owner = (members ?? [])
      .filter((m) => m.dir === "" || path.startsWith(m.dir + "/"))
      .sort((a, b) => b.dir.length - a.dir.length)[0];
    const reached = owner
      ? failed.filter((name) => owner.uses.includes(name))
      : failed;
    if (reached.length)
      out[path] =
        `depends on ${reached[0]}, whose build script did not finish` +
        (reached.length > 1 ? ` (and ${reached.length - 1} more)` : "");
  }
  return out;
}
