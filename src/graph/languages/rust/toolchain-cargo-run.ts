// SPDX-License-Identifier: MIT
/**
 * C-43: the cargo commands a run makes in its copy of the project before
 * and after rust-analyzer: the configured build target, the metadata and
 * feature-resolved tree, the effective cfg flags, the selected binary's
 * check, and the inputs build scripts declared.
 */
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runProcess } from "../../../backends/process.js";
import { cargoArtifacts, type ExpectedUnits } from "./cargo-units.js";
import { inPackage, KEPT_BY_TOOLS } from "./toolchain-named-files.js";
import {
  capturedBinaryInputs,
  cargoFacts,
  expectedUnits,
  selectedBinary,
  TREE_FORMAT,
  treeFeatures,
  treePackages,
  type CargoFacts,
  type Metadata,
} from "./toolchain-cargo.js";
import {
  cancelled,
  firstLine,
  type RustInstallation,
  type Unavailable,
} from "./toolchain-install.js";

/** The options of one of the run's processes, given a time bound (tests only). */
export type RunOptions = (
  timeoutMs?: number,
) => Parameters<typeof runProcess>[2];

/**
 * Sol review of 3d7fe37e, item 6: Cargo's own reading of its
 * configuration, in the run's copy (it reads what the run reads). The
 * `config get` command is unstable; RUSTC_BOOTSTRAP lets this one call
 * use it, and it writes nothing.
 */
export async function cargoBuildTarget(
  install: Pick<RustInstallation, "cargo" | "host">,
  env: Record<string, string>,
  options: RunOptions,
): Promise<{ targets: string[]; buildFor: string } | Unavailable> {
  const configGet = await runProcess(
    install.cargo,
    [
      "-Zunstable-options",
      "config",
      "get",
      "--format",
      "json-value",
      "build.target",
    ],
    { ...options(), env: { ...env, RUSTC_BOOTSTRAP: "1" } },
  );
  cancelled(configGet);
  let configured: unknown;
  if (configGet.kind === "exited" && configGet.code === 0)
    try {
      configured = JSON.parse(configGet.stdout.trim());
    } catch {
      return {
        unavailable: `cargo config get build.target gave unreadable output: ${firstLine(configGet)}`,
      };
    }
  else if (!/is not set/.test(configGet.stderr))
    return {
      unavailable: `cargo config get build.target failed: ${firstLine(configGet)}`,
    };
  const targets =
    configured === undefined
      ? []
      : Array.isArray(configured)
        ? configured.map(String)
        : typeof configured === "string"
          ? [configured]
          : [JSON.stringify(configured)];
  if (targets.length > 1)
    return {
      unavailable: `the Cargo configuration names more than one build target (${targets.join(", ")}); the route uses one configuration`,
    };
  if (targets[0]?.endsWith(".json"))
    return {
      unavailable: `the Cargo configuration names a target file (${targets[0]}); the route supports named targets only`,
    };
  const buildFor = targets[0] ?? install.host;
  return { targets, buildFor };
}

/** The feature lists Cargo builds each `name version` with. */
export interface UnitFeatures {
  all: ReadonlyMap<string, string[][]>;
  /** Without what only dev-dependencies ask for. */
  shipped: ReadonlyMap<string, string[][]>;
}

/** What the run's `cargo metadata` gave, and why the index is partial so far. */
export interface CargoRunFacts {
  partial: string[];
  facts: CargoFacts;
  units: ExpectedUnits | undefined;
  /** The metadata the metadata-only proc-macro proof may use. */
  macroMetadata: Metadata | undefined;
  cfgFlags: string[];
  /** Every cfg of the build target, those flags included. */
  cfg?: string[];
  /** What `cargo metadata` said, when it could be read. */
  metadata?: Metadata;
  unitFeatures: UnitFeatures;
  /** Package folders resolved outside the run, the checkout and the crate cache. */
  resolvedFolders: Set<string>;
  /** Every package's folders, by package name. */
  packageDirs: Map<string, string[]>;
  /** The registry packages cargo resolved, as `name version`. */
  registryPackages: string[];
}

export async function cargoRunFacts(
  install: Pick<RustInstallation, "cargo" | "cargoHome">,
  env: Record<string, string>,
  options: RunOptions,
  run: {
    root: string;
    project: string;
    runReal: string;
    /** The run's paths as the project writes them. */
    shorten: (text: string) => string;
    buildFor: string;
    targets: readonly string[];
    manifest: string | undefined;
    capturedSources: ReadonlyMap<string, string> | undefined;
    /** How Cargo is told which features the run has on, if not the default. */
    features: readonly string[];
    macroInputsCaptured: boolean;
    macroManifests: ReadonlyMap<string, string | undefined>;
  },
): Promise<CargoRunFacts | Unavailable> {
  const {
    root,
    project,
    runReal,
    shorten,
    buildFor,
    targets,
    manifest,
    capturedSources,
    features,
    macroInputsCaptured,
    macroManifests,
  } = run;
  const partial: string[] = [];
  // cargo metadata as rust-analyzer will ask it; when it fails offline,
  // rust-analyzer silently falls back to the workspace alone.
  const meta = await runProcess(
    install.cargo,
    [
      "metadata",
      "--format-version",
      "1",
      "--offline",
      "--filter-platform",
      buildFor,
      ...features,
    ],
    options(),
  );
  cancelled(meta);
  let facts: CargoFacts = {
    procMacroPackages: [],
    procMacroTargets: [],
    libraryRoots: [],
  };
  let units: ExpectedUnits | undefined;
  let macroMetadata: Metadata | undefined;
  let cfgFlags: string[] = [];
  let cfg: string[] | undefined;
  let known: Metadata | undefined;
  let unitFeatures: UnitFeatures = { all: new Map(), shipped: new Map() };
  const registryPackages = new Set<string>();
  const resolvedFolders = new Set<string>();
  const packageDirs = new Map<string, string[]>();
  if (meta.kind === "exited" && meta.code === 0)
    try {
      const metadata = JSON.parse(meta.stdout) as Metadata;
      known = metadata;
      facts = cargoFacts(metadata, project);
      if (manifest && capturedSources) {
        const selected = selectedBinary(
          metadata,
          project,
          manifest,
          capturedSources,
        );
        if (!selected)
          return {
            unavailable:
              "the selected Rust manifest must resolve to one standalone, dependency-free binary with a captured root",
          };
        facts.selected = selected;
      }
      // What cargo builds for this configuration (feature-resolved).
      const treeOf = async (edges: string) => {
        const run = await runProcess(
          install.cargo,
          [
            "tree",
            "--workspace",
            "--offline",
            "--target",
            buildFor,
            "-e",
            edges,
            ...features,
            "--prefix",
            "none",
            "--format",
            TREE_FORMAT,
            "--charset",
            "ascii",
          ],
          options(),
        );
        cancelled(run);
        // It names the workspace's own packages at least.
        return run.kind === "exited" && run.code === 0 && run.stdout.trim()
          ? run.stdout
          : undefined;
      };
      const tree = await treeOf("normal,build,dev");
      // A dev-dependency's features are not in the program Cargo ships: the
      // tree without those edges is one more build of what it lists.
      const shipped = await treeOf("normal,build");
      if (tree !== undefined && shipped === undefined)
        partial.push("cargo tree gave no packages without dev-dependencies");
      unitFeatures = {
        all: treeFeatures(tree ?? ""),
        shipped: treeFeatures(shipped ?? ""),
      };
      units = expectedUnits(
        metadata,
        tree === undefined ? undefined : treePackages(tree),
      );
      if (!units) partial.push("cargo metadata gave no resolved graph");
      if (
        macroInputsCaptured &&
        !manifest &&
        !features.length &&
        !targets.length &&
        tree !== undefined &&
        metadata.packages.every(
          (pkg) =>
            pkg.source !== null || macroManifests.has(pkg.manifest_path ?? ""),
        )
      )
        macroMetadata = metadata;
      // Sol review of 3d7fe37e, item 6: the cfg flags the configuration's
      // rustflags add, as Cargo applies them: its cfg print for a member,
      // less the same print with every rustflags source overridden.
      const member = metadata.packages.find(
        (pkg) => pkg.id === metadata.workspace_members[0],
      )?.name;
      const printCfg = async (extra: Record<string, string>) => {
        const result = await runProcess(
          install.cargo,
          [
            "rustc",
            "-Zunstable-options",
            "--print",
            "cfg",
            "--offline",
            "--target",
            buildFor,
            ...(member ? ["-p", member] : []),
            ...features,
          ],
          {
            ...options(),
            env: { ...env, RUSTC_BOOTSTRAP: "1", ...extra },
          },
        );
        cancelled(result);
        return result.kind === "exited" && result.code === 0
          ? new Set(
              result.stdout
                .split("\n")
                .map((x) => x.trim())
                .filter(Boolean),
            )
          : firstLine(result, shorten);
      };
      const effective = await printCfg({});
      const plain = await printCfg({ CARGO_ENCODED_RUSTFLAGS: "" });
      const unreadable = (why: string) =>
        `the effective cfg could not be read (cargo rustc --print cfg): ${why}`;
      if (typeof effective === "string") partial.push(unreadable(effective));
      else if (typeof plain === "string") partial.push(unreadable(plain));
      else {
        cfgFlags = [...effective].filter((x) => !plain.has(x)).sort();
        cfg = [...effective];
      }
      // Record external package folders. Registry sources extracted inside
      // this run are temporary copies of inputs covered by the crate cache key.
      const cacheReal = await realpath(install.cargoHome).catch(
        () => install.cargoHome,
      );
      const rootReal = await realpath(root).catch(() => root);
      for (const pkg of metadata.packages) {
        if (!pkg.manifest_path) continue;
        const dir = await realpath(dirname(pkg.manifest_path)).catch(
          () => null,
        );
        if (!dir) continue;
        const under = (base: string) => {
          const r = relative(base, dir);
          return !r.startsWith("..") && !isAbsolute(r);
        };
        if (under(runReal) || under(rootReal) || under(cacheReal)) continue;
        resolvedFolders.add(dir);
      }
      for (const pkg of metadata.packages)
        if (/^(registry|sparse)\+/.test(pkg.source ?? "") && pkg.version)
          registryPackages.add(`${pkg.name} ${pkg.version}`);
      for (const pkg of metadata.packages)
        if (pkg.manifest_path)
          packageDirs.set(pkg.name, [
            ...(packageDirs.get(pkg.name) ?? []),
            dirname(pkg.manifest_path),
          ]);
    } catch {
      partial.push("cargo metadata gave unreadable output");
    }
  else
    partial.push(
      `cargo metadata failed offline (dependencies not in the crate cache?): ${firstLine(meta, shorten)}`,
    );
  return {
    partial,
    facts,
    units,
    macroMetadata,
    cfgFlags,
    ...(cfg ? { cfg } : {}),
    ...(known ? { metadata: known } : {}),
    unitFeatures,
    resolvedFolders,
    packageDirs,
    registryPackages: [...registryPackages].sort(),
  };
}

/** A selected manifest's binary passes cargo check with only captured inputs. */
export async function checkSelectedBinary(
  cargo: string,
  options: RunOptions,
  run: {
    partial: readonly string[];
    facts: CargoFacts;
    buildFor: string;
    target: string;
    project: string;
    cwd: string;
    capturedSources: ReadonlyMap<string, string>;
  },
): Promise<Unavailable | undefined> {
  const { partial, facts, buildFor, target, project, cwd, capturedSources } =
    run;
  if (partial.length || !facts.selected)
    return {
      unavailable:
        partial[0] ?? "the selected Rust configuration could not be verified",
    };
  const check = await runProcess(
    cargo,
    ["check", "--offline", "--all-targets", "--target", buildFor],
    options(),
  );
  cancelled(check);
  if (check.kind !== "exited" || check.code !== 0)
    return {
      unavailable: `the selected Rust build did not pass cargo check: ${firstLine(check)}`,
    };
  if (
    !capturedBinaryInputs(
      target,
      buildFor,
      project,
      cwd,
      facts.selected,
      capturedSources,
    )
  )
    return {
      unavailable:
        "the selected Rust binary has unverified compiler source inputs",
    };
  return undefined;
}

/** The `rerun-if-changed` paths a build script printed in its `output`. */
function rerunIfChanged(output: string): string[] {
  return [...output.matchAll(/^cargo::?rerun-if-changed=(.+)$/gm)].map((m) =>
    m[1]!.trim(),
  );
}

/**
 * Sol review of 3d7fe37e, item 3: every `rerun-if-changed` input a build
 * script declared outside the checkout and the run, and in the checkout those
 * outside every package's folder (in one the key sees it).
 */
export async function buildScriptInputs(
  target: string,
  packageDirs: ReadonlyMap<string, string[]>,
  root: string,
  run: string,
  runReal: string,
  /** The folders of the packages, whose files the key has. */
  packages: readonly string[],
  /** For a folder below the checkout's root: the run's copy, the checkout and
   * the folder in both. What its key does not hold is an input too. */
  nested?: { copy: string; checkout: string; dir: string },
): Promise<{ resolvedFiles: Set<string>; named: Set<string> }> {
  const resolvedFiles = new Set<string>();
  const named = new Set<string>();
  const rootReal = await realpath(root).catch(() => root);
  for (const { name, output } of (await cargoArtifacts(target)).outputs) {
    let text: string;
    try {
      text = await readFile(output, "utf8");
    } catch {
      continue;
    }
    for (const declared of rerunIfChanged(text)) {
      const bases = isAbsolute(declared) ? [""] : (packageDirs.get(name) ?? []);
      for (const base of bases) {
        const path = await realpath(resolve(base, declared)).catch(() =>
          resolve(base, declared),
        );
        const inside = (b: string) => {
          const r = relative(b, path);
          return !r.startsWith("..") && !isAbsolute(r);
        };
        if (nested && inside(nested.copy)) {
          const at = relative(nested.copy, path).split(sep).join("/");
          if (at && at !== nested.dir && !at.startsWith(`${nested.dir}/`))
            resolvedFiles.add(resolve(nested.checkout, at));
          continue;
        }
        const checkout = [join(runReal, "project"), rootReal].find(inside);
        if (checkout) {
          // As written too: a link there can lead elsewhere later.
          for (const each of [path, resolve(base, declared)]) {
            const at = relative(checkout, each).split(sep).join("/");
            if (
              at &&
              !at.startsWith("..") &&
              !inPackage(at, packages) &&
              !KEPT_BY_TOOLS.test(at)
            )
              named.add(at);
          }
        } else if (!inside(run) && !inside(runReal)) resolvedFiles.add(path);
      }
    }
  }
  return { resolvedFiles, named };
}
