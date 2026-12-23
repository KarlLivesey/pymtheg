// SPDX-License-Identifier: MIT
/**
 * The rust-project.json a trusted run gives rust-analyzer: the crates of
 * every workspace in the run's copy, from `cargo metadata`, with what the
 * run's own `cargo check` built (cfgs, environment, OUT_DIR and proc-macro
 * libraries). rust-analyzer then loads all of them at once and builds
 * nothing. Crates, order and edges are those it makes of a Cargo workspace
 * itself, so its answers are the same.
 */
import { dirname, join, relative, sep } from "node:path";
import { z } from "zod";
import { holds } from "./cfg.js";
import {
  markedVersion,
  type Metadata,
  type MetadataTarget,
} from "./toolchain-cargo.js";
import type { UnitFeatures } from "./toolchain-cargo-run.js";

/** What `cargo check` made for one package. */
export interface BuildOutput {
  cfgs: string[];
  env: Record<string, string>;
  outDir?: string;
  /** The proc-macro library, when the package has one and it was built. */
  macros?: string;
}

/** One Cargo workspace of the run's copy. */
export interface BuiltWorkspace {
  metadata: Metadata;
  /** By package id. */
  outputs: ReadonlyMap<string, BuildOutput>;
  /** The cfg flags its Cargo configuration adds. */
  cfgFlags: readonly string[];
  /** The environment its Cargo configuration sets. */
  env: Readonly<Record<string, string>>;
}

const executed = z.object({
  reason: z.literal("build-script-executed"),
  package_id: z.string(),
  cfgs: z.array(z.string()),
  env: z.array(z.tuple([z.string(), z.string()])),
  out_dir: z.string(),
});
const artifact = z.object({
  reason: z.literal("compiler-artifact"),
  package_id: z.string(),
  target: z.object({ kind: z.array(z.string()) }),
  filenames: z.array(z.string()),
});

/** The build outputs in `cargo check --message-format=json`'s messages. */
export function buildOutputs(messages: string): Map<string, BuildOutput> {
  const outputs = new Map<string, BuildOutput>();
  const of = (id: string) => {
    let output = outputs.get(id);
    if (!output) outputs.set(id, (output = { cfgs: [], env: {} }));
    return output;
  };
  for (const line of messages.split("\n")) {
    // A build script or macro may print lines of its own.
    if (!/^\{"reason":"(build-script-executed|compiler-artifact)"/.test(line))
      continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    const script = executed.safeParse(message).data;
    if (script) {
      const output = of(script.package_id);
      output.cfgs.push(...script.cfgs.filter(readableCfg));
      Object.assign(output.env, Object.fromEntries(script.env));
      if (script.out_dir) output.outDir = script.out_dir;
      continue;
    }
    const built = artifact.safeParse(message).data;
    if (!built?.target.kind.includes("proc-macro")) continue;
    const library = built.filenames.find((file) =>
      /\.(so|dylib|dll)$/i.test(file),
    );
    if (library) of(built.package_id).macros ??= library;
  }
  return outputs;
}

/** rust-analyzer refuses a whole project file for one cfg it cannot read. */
const readableCfg = (cfg: string) => /^[^=]+(="[^]*")?$/.test(cfg);

type TargetRole = "lib" | "proc-macro" | "script" | "other";
const LIBRARIES = new Set(["lib", "rlib", "dylib", "cdylib", "staticlib"]);
function roleOf(target: MetadataTarget): TargetRole {
  for (const kind of target.kind) {
    if (kind === "proc-macro") return "proc-macro";
    if (kind === "custom-build") return "script";
    if (LIBRARIES.has(kind)) return "lib";
  }
  return "other";
}

interface ProjectCrate {
  display_name: string;
  root_module: string;
  edition: string;
  version: string;
  deps: { crate: number; name: string }[];
  cfg: string[];
  env: Record<string, string>;
  is_workspace_member: boolean;
  source: { include_dirs: string[]; exclude_dirs: string[] };
  is_proc_macro: boolean;
  proc_macro_dylib_path?: string;
  proc_macro_cwd: string;
  repository?: string;
}
export interface ProjectFile {
  sysroot: string;
  sysroot_src: string;
  crates: ProjectCrate[];
}

const EDITIONS = ["2015", "2018", "2021", "2024"];
const byId = (a: { id: string }, b: { id: string }) =>
  a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

/** The project file of these workspaces, the first one's crates first. */
export function projectFile(
  workspaces: readonly BuiltWorkspace[],
  { sysroot, cargo }: { sysroot: string; cargo: string },
  /** Only the packages in these folders, and what they depend on. */
  only?: ReadonlySet<string>,
): ProjectFile {
  let crates: ProjectCrate[] = [];
  for (const workspace of workspaces) addWorkspace(crates, workspace, cargo);
  if (only) crates = reachedFrom(crates, only);
  return {
    sysroot,
    sysroot_src: join(sysroot, "lib", "rustlib", "src", "rust", "library"),
    crates,
  };
}

/** The crates of the packages in these folders and all they depend on. */
function reachedFrom(
  crates: readonly ProjectCrate[],
  folders: ReadonlySet<string>,
): ProjectCrate[] {
  const kept = new Set(
    crates.flatMap(({ env }, at) =>
      folders.has(env.CARGO_MANIFEST_DIR ?? "") ? [at] : [],
    ),
  );
  // A set visits what is added to it on the way.
  for (const at of kept)
    for (const { crate } of crates[at]!.deps) kept.add(crate);
  const order = [...kept].sort((a, b) => a - b);
  const place = new Map(order.map((at, now) => [at, now]));
  return order.map((at) => ({
    ...crates[at]!,
    deps: crates[at]!.deps.map((dep) => ({
      ...dep,
      crate: place.get(dep.crate)!,
    })),
  }));
}

type Package = Metadata["packages"][number];

/** The cfgs one package of the project was built with. */
export interface PackageBuilds {
  folder: string;
  flags: string[];
  /** One list per unit, when Cargo builds it with more than one. */
  units?: string[][];
  /** Those only the shipped program has, without dev-dependencies. */
  shipped?: string[][];
  /**
   * Then what its build script prints, by which unit is not told: any of
   * its units may be without it.
   */
  unsure?: string[];
  /** Roots of targets that need a feature that is off, and of the others. */
  off: string[];
  on: string[];
  /** Folders with only tests, benches and examples: built with dev edges. */
  dev: string[];
  /** Its name and its features with what each turns on, as in its manifest. */
  name?: string;
  features?: Record<string, string[]>;
  /** The project's crates by the names code of this package has for them. */
  crates?: Record<string, string>;
  /** The folders of all the project's packages it is built with. */
  needs?: string[];
  /** The project's packages behind the names that its features ask by. */
  asks?: Record<string, string>;
  /** The features its tests ask of the project's packages, by folder. */
  tests?: Record<string, string[]>;
  /** A procedural macro: it and what it needs are built for the host. */
  host?: true;
  /** Project paths its build script named as its input (toolchain-made-of.ts). */
  reads?: string[];
  /** Its generated code or macros lead to files that are not known. */
  loose?: true;
  /** What its build script printed, if it has one. */
  printed?: string[];
}

/** A package's own cfgs: its features and what its build script set. */
const ownFlags = (features: readonly string[] = [], built?: BuildOutput) => [
  ...features.map((feature) => `feature=${JSON.stringify(feature)}`),
  ...(built?.cfgs ?? []),
];

/**
 * Where tests, benches or examples have their roots, and nothing else has: no
 * other target's root is in the folder, nor does the folder lie beside one,
 * whose modules may be in it. A build script has no modules there.
 */
function devFolders(targets: readonly MetadataTarget[]): string[] {
  const isDev = ({ kind }: MetadataTarget) =>
    kind.some((each) => ["test", "bench", "example"].includes(each));
  const others = targets.filter((target) => !isDev(target));
  return [
    ...new Set(targets.filter(isDev).map(({ src_path }) => dirname(src_path))),
  ].filter(
    (folder) =>
      !others.some(
        ({ kind, src_path }) =>
          src_path.startsWith(folder + sep) ||
          (!kind.includes("custom-build") &&
            folder.startsWith(dirname(src_path) + sep)),
      ),
  );
}

/** The cfgs of every package that is source here, not a registry's. */
export function packageBuilds(
  { metadata, outputs }: BuiltWorkspace,
  common: readonly string[],
  /** The target's name, which `common` has the flags of. */
  target: string,
  unitFeatures: UnitFeatures,
): PackageBuilds[] {
  const nodes = new Map(metadata.resolve?.nodes.map((node) => [node.id, node]));
  const homes = new Map(
    metadata.packages.flatMap(({ id, source, manifest_path }) =>
      source == null ? [[id, dirname(manifest_path ?? "")] as const] : [],
    ),
  );
  /** Through other packages too: a registry's can need one of these. */
  const needs = (id: string) => {
    const met = new Set([id]);
    for (const each of met)
      for (const { pkg } of nodes.get(each)?.deps ?? []) met.add(pkg);
    met.delete(id);
    return [...met].flatMap((each) => homes.get(each) ?? []);
  };
  const names = new Map(metadata.packages.map(({ id, name }) => [id, name]));
  const flagsHere = new Set(common);
  /** Whether a dependency written for a platform is one of this target. */
  const here = (platform: string | null | undefined) =>
    platform == null ||
    platform === target ||
    holds(/^cfg\((.*)\)$/s.exec(platform)?.[1] ?? "?", flagsHere) === true;
  /** The dependencies of a kind that Cargo resolved to a package here. */
  const asked = (pkg: Package, kind: string | null) =>
    (pkg.dependencies ?? []).flatMap((dependency) => {
      if (dependency.kind !== kind || !here(dependency.target)) return [];
      const found = (nodes.get(pkg.id)?.deps ?? []).filter(
        ({ pkg: id }) => names.get(id) === dependency.name,
      );
      const home = found.length === 1 ? homes.get(found[0]!.pkg) : undefined;
      return home === undefined ? [] : [{ ...dependency, home }];
    });
  const tests = (pkg: Package) => {
    const byHome: Record<string, string[]> = {};
    for (const { home, features = [] } of asked(pkg, "dev"))
      (byHome[home] ??= []).push(...features);
    return byHome;
  };
  return metadata.packages
    .filter((pkg) => pkg.source == null)
    .map((pkg) => {
      const features = nodes.get(pkg.id)?.features ?? [];
      const flags = (some: readonly string[]) => [
        ...common,
        ...ownFlags(some, outputs.get(pkg.id)),
      ];
      const key = `${pkg.name} ${pkg.version}`;
      const units = unitFeatures.all.get(key) ?? [];
      const shipped = (unitFeatures.shipped.get(key) ?? []).filter(
        (each) => !units.some((other) => other.join() === each.join()),
      );
      const roots = (on: boolean) =>
        pkg.targets
          .filter(
            (target) =>
              (target["required-features"] ?? []).every((each) =>
                features.includes(each),
              ) === on,
          )
          .map((target) => target.src_path);
      return {
        folder: dirname(pkg.manifest_path ?? ""),
        flags: flags(features),
        // The metadata also has the features that another platform asks for.
        ...(units.length &&
        (units.length + shipped.length > 1 ||
          units[0]!.length !== features.length ||
          !units[0]!.every((each) => features.includes(each)))
          ? {
              units: units.map(flags),
              shipped: shipped.map(flags),
              unsure: outputs.get(pkg.id)?.cfgs ?? [],
            }
          : {}),
        off: roots(false),
        on: roots(true),
        dev: devFolders(pkg.targets),
        name: pkg.name,
        features: pkg.features ?? {},
        crates: Object.fromEntries([
          ...pkg.targets.flatMap(({ kind, name }) =>
            kind.some((each) => LIBRARIES.has(each)) ||
            kind.includes("proc-macro")
              ? [[name.replaceAll("-", "_"), dirname(pkg.manifest_path ?? "")]]
              : [],
          ),
          ...(nodes.get(pkg.id)?.deps ?? []).flatMap(({ name, pkg: id }) =>
            homes.has(id) ? [[name, homes.get(id)!]] : [],
          ),
        ]) as Record<string, string>,
        needs: needs(pkg.id),
        asks: Object.fromEntries(
          asked(pkg, null).map(({ name, rename, home }) => [
            rename ?? name,
            home,
          ]),
        ),
        tests: tests(pkg),
        ...(pkg.targets.some(({ kind }) => kind.includes("proc-macro"))
          ? { host: true as const }
          : {}),
        ...(pkg.targets.some(({ kind }) => kind.includes("custom-build"))
          ? { printed: outputs.get(pkg.id)?.cfgs ?? [] }
          : {}),
      };
    });
}

/** The environment Cargo compiles a package's crates with. */
function packageEnvironment(pkg: Package, cargo: string) {
  const [core = "", ...pre] = (pkg.version ?? "").split("+")[0]!.split("-");
  const [major = "", minor = "", patch = ""] = core.split(".");
  return {
    CARGO: cargo,
    CARGO_MANIFEST_DIR: dirname(pkg.manifest_path ?? ""),
    CARGO_MANIFEST_PATH: pkg.manifest_path ?? "",
    CARGO_PKG_NAME: pkg.name,
    CARGO_PKG_VERSION: pkg.version ?? "",
    CARGO_PKG_VERSION_MAJOR: major,
    CARGO_PKG_VERSION_MINOR: minor,
    CARGO_PKG_VERSION_PATCH: patch,
    CARGO_PKG_VERSION_PRE: pre.join("-"),
    CARGO_PKG_AUTHORS: (pkg.authors ?? []).join(":"),
    CARGO_PKG_DESCRIPTION: pkg.description ?? "",
    CARGO_PKG_HOMEPAGE: pkg.homepage ?? "",
    CARGO_PKG_REPOSITORY: pkg.repository ?? "",
    CARGO_PKG_LICENSE: pkg.license ?? "",
    CARGO_PKG_LICENSE_FILE: pkg.license_file ?? "",
    CARGO_PKG_README: pkg.readme ?? "",
    CARGO_PKG_RUST_VERSION: pkg.rust_version ?? "",
  };
}

function addWorkspace(
  crates: ProjectCrate[],
  { metadata, outputs, cfgFlags, env }: BuiltWorkspace,
  cargo: string,
) {
  const members = new Set(metadata.workspace_members);
  const nodes = new Map(metadata.resolve?.nodes.map((node) => [node.id, node]));
  const packages = [...metadata.packages].sort(byId);
  const libraries = new Map<string, number>();
  const cratesOf = new Map<string, { at: number; role: TargetRole }[]>();
  // An edge that would close a cycle is refused by rust-analyzer, which adds
  // them in the file's order; so only edges that close none are written.
  const reaches = (from: number, to: number, seen = new Set<number>()) => {
    const open = [from];
    for (let at = open.pop(); at !== undefined; at = open.pop()) {
      if (at === to) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      for (const dep of crates[at]!.deps) open.push(dep.crate);
    }
    return false;
  };
  const link = (from: number, name: string, to: number) => {
    const { deps } = crates[from]!;
    if (deps.some((dep) => dep.crate === to && dep.name === name)) return;
    if (!reaches(to, from)) deps.push({ crate: to, name });
  };
  for (const pkg of packages) {
    const member = members.has(pkg.id);
    const local = pkg.source == null;
    const folder = dirname(pkg.manifest_path ?? "");
    const built = outputs.get(pkg.id);
    const within = (path: string) => {
      const rel = relative(folder, path);
      return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep));
    };
    const own: { at: number; role: TargetRole }[] = [];
    cratesOf.set(pkg.id, own);
    const source = {
      include_dirs: [
        ...new Set([
          folder,
          ...(built?.outDir ? [built.outDir] : []),
          ...pkg.targets
            .map((target) => dirname(target.src_path))
            .filter((dir) => !within(dir)),
        ]),
      ].sort(),
      exclude_dirs: [
        ".git",
        ...(local ? ["target"] : []),
        // Only a member's tests, examples and benches are crates.
        ...(member ? [] : ["tests", "examples", "benches"]),
      ].map((name) => join(folder, name)),
    };
    for (const target of pkg.targets) {
      const role = roleOf(target);
      const library = role === "lib" || role === "proc-macro";
      if (!library && !member) continue;
      const at = crates.length;
      own.push({ at, role });
      if (library) libraries.set(pkg.id, at);
      crates.push({
        // A symbol names its package, whatever the crate is called; the
        // names crates use for each other are on the edges.
        display_name: pkg.name,
        root_module: target.src_path,
        edition: EDITIONS.includes(pkg.edition ?? "")
          ? pkg.edition!
          : EDITIONS.at(-1)!,
        version: markedVersion(pkg),
        deps: [],
        cfg: [...cfgFlags, ...ownFlags(nodes.get(pkg.id)?.features, built)],
        env: {
          ...env,
          ...packageEnvironment(pkg, cargo),
          CARGO_CRATE_NAME: target.name.replaceAll("-", "_"),
          ...built?.env,
          ...(built?.outDir ? { OUT_DIR: built.outDir } : {}),
        },
        is_workspace_member: local,
        source,
        is_proc_macro: role === "proc-macro",
        ...(role === "proc-macro" && built?.macros
          ? { proc_macro_dylib_path: built.macros }
          : {}),
        proc_macro_cwd: member ? (metadata.workspace_root ?? folder) : folder,
        ...(pkg.repository ? { repository: pkg.repository } : {}),
      });
    }
    const library = libraries.get(pkg.id);
    const name = pkg.targets.find((target) =>
      ["lib", "proc-macro"].includes(roleOf(target)),
    )?.name;
    if (library === undefined || name === undefined) continue;
    for (const { at, role } of own)
      if (at !== library && role !== "script")
        link(at, name.replaceAll("-", "_"), library);
  }
  // A dev-dependency between members can close a cycle that a normal one
  // would then lose to: those edges come last.
  const late: [number, string, number][] = [];
  for (const pkg of packages) {
    const deps = [...(nodes.get(pkg.id)?.deps ?? [])].sort((a, b) =>
      byId({ id: a.pkg }, { id: b.pkg }),
    );
    for (const dep of deps) {
      const to = libraries.get(dep.pkg);
      if (to === undefined || !dep.name) continue;
      const kinds = new Set(dep.dep_kinds?.map(({ kind }) => kind) ?? [null]);
      for (const kind of [null, "dev", "build"]) {
        if (!kinds.has(kind)) continue;
        for (const { at, role } of cratesOf.get(pkg.id)!) {
          if ((kind === "build") !== (role === "script")) continue;
          const library = role === "lib" || role === "proc-macro";
          if (
            kind === "dev" &&
            library &&
            members.has(pkg.id) &&
            members.has(dep.pkg)
          )
            late.push([at, dep.name, to]);
          else link(at, dep.name, to);
        }
      }
    }
  }
  for (const [from, name, to] of late) link(from, name, to);
}
