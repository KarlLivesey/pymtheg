// SPDX-License-Identifier: MIT
/**
 * What a trusted run builds before rust-analyzer starts: the build scripts
 * and proc macros of its copy, once, by Cargo. The project file made from it
 * replaces rust-analyzer's own reading of the Cargo project. Without one
 * (an older Cargo, unreadable output) rust-analyzer reads and builds the
 * project itself, as it always did.
 */
import { rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { runProcess } from "../../../backends/process.js";
import { readToml, table } from "./toml.js";
import type { ExpectedUnits } from "./cargo-units.js";
import { markedVersion, sharedKeys, type Metadata } from "./toolchain-cargo.js";
import type { CargoRunFacts, RunOptions } from "./toolchain-cargo-run.js";
import { cancelled, type RustInstallation } from "./toolchain-install.js";
import {
  withoutValues,
  withScriptVariables,
  type ScriptVariables,
} from "./toolchain-script-variables.js";
import {
  scriptFailures,
  type ScriptFailure,
} from "./toolchain-script-messages.js";
import {
  buildOutputs,
  packageBuilds,
  projectFile,
  type BuildOutput,
  type PackageBuilds,
  type ProjectFile,
} from "./toolchain-project-file.js";

export interface BuiltProject {
  file: ProjectFile;
  /** The cfgs each package of the project was built with. */
  packages: PackageBuilds[];
  /** What the build should have made and has not. */
  missing: { scripts: string[]; macros: string[] };
  /** Why, for the scripts that failed. */
  failures: Map<string, ScriptFailure>;
  /** The variables the scripts named, for the run's key. */
  variables: ScriptVariables;
  /** The packages an index made from the file still names alike. */
  ambiguousCrates: string[];
}

/**
 * The environment the Cargo configuration sets for compilers. Cargo prints
 * each value with the file it is from, which a relative one starts at.
 */
async function configuredEnvironment(
  cargo: string,
  env: Record<string, string>,
  options: RunOptions,
): Promise<Record<string, string> | undefined> {
  const run = await runProcess(
    cargo,
    ["-Zunstable-options", "config", "get", "--show-origin", "env"],
    { ...options(), env: { ...env, RUSTC_BOOTSTRAP: "1" } },
  );
  cancelled(run);
  if (run.kind !== "exited") return undefined;
  if (run.code !== 0) return /is not set/.test(run.stderr) ? {} : undefined;
  const entries = table(readToml(run.stdout)?.env);
  if (!entries) return undefined;
  const out: Record<string, string> = {};
  for (const [name, entry] of Object.entries(entries)) {
    const value = table(entry)?.value ?? entry;
    if (typeof value !== "string") return undefined;
    if (table(entry)?.force !== true && env[name] !== undefined) {
      out[name] = env[name];
      continue;
    }
    if (table(entry)?.relative !== true) {
      out[name] = value;
      continue;
    }
    const line = run.stdout
      .split("\n")
      .find((text) => text.startsWith(`env.${name}.value = `));
    const origin = line?.slice(line.lastIndexOf(" # ") + 3);
    if (!origin || !isAbsolute(origin)) return undefined;
    out[name] = resolve(dirname(dirname(origin)), value);
  }
  return out;
}

/** The project file, or undefined when rust-analyzer must do it all itself. */
export async function builtProject(
  install: Pick<RustInstallation, "cargo" | "user">,
  env: Record<string, string>,
  options: RunOptions,
  limitMs: number | undefined,
  run: {
    cargoRun: CargoRunFacts;
    /** Kept between runs, as its target folder is. */
    folder: string;
    outputs: string;
    project: string;
    sysroot: string;
    /** Only a selected manifest names its target to Cargo. */
    target: string | undefined;
    /** The target it builds for in any case. */
    buildFor: string;
    features: readonly string[];
    /** Takes the run's own folders and the user's home out of a message. */
    shorten: (text: string) => string;
  },
): Promise<BuiltProject | undefined> {
  const { metadata, cfg, cfgFlags, partial } = run.cargoRun;
  if (partial.length || !metadata?.resolve || !cfg) return undefined;
  const configured = await configuredEnvironment(install.cargo, env, options);
  if (!configured) return undefined;
  // As rust-analyzer asks Cargo: only build scripts and proc macros, and a
  // unit that fails leaves the others to finish. Cargo keeps that option for
  // nightly; its own switch lets a stable one take it without telling rustc,
  // whose nightly features would change what a build script finds.
  const {
    built: check,
    variables,
    passed,
  } = await withScriptVariables(
    { folder: run.folder, target: run.outputs },
    env,
    install.user,
    async (given) => {
      const result = await runProcess(
        install.cargo,
        [
          "check",
          "--quiet",
          "--workspace",
          "--all-targets",
          "--message-format=json",
          "--keep-going",
          ...(run.target ? ["--target", run.target] : []),
          ...run.features,
          "--compile-time-deps",
          "-Zunstable-options",
        ],
        {
          ...options(limitMs),
          env: {
            ...given,
            ...env,
            __CARGO_TEST_CHANNEL_OVERRIDE_DO_NOT_USE_THIS: "nightly",
          },
        },
      );
      cancelled(result);
      return result;
    },
  );
  // Cargo ends every build it started with this line, a failed one too.
  if (
    check.kind !== "exited" ||
    !/^\{"reason":"build-finished"/m.test(check.stdout)
  )
    return undefined;
  const within = (path: string) =>
    relative(run.project, path).split(sep).join("/");
  const workspace = {
    metadata,
    outputs: buildOutputs(check.stdout),
    cfgFlags,
    env: configured,
  };
  const missing = unbuilt(run.cargoRun.units, metadata, workspace.outputs);
  return {
    file: projectFile([workspace], {
      sysroot: run.sysroot,
      cargo: install.cargo,
    }),
    missing,
    failures: scriptFailures(
      check.stderr,
      missing.scripts,
      metadata,
      (text) => {
        const own = withoutValues(text, passed);
        return own === undefined ? undefined : run.shorten(own);
      },
    ),
    variables,
    ambiguousCrates: sharedKeys(metadata, markedVersion),
    packages: packageBuilds(
      workspace,
      [...cfg, "rust_analyzer"],
      run.buildFor,
      run.cargoRun.unitFeatures,
    ).map((pkg) => ({
      ...pkg,
      folder: within(pkg.folder),
      off: pkg.off.map(within),
      on: pkg.on.map(within),
      dev: pkg.dev.map(within),
      crates: named(pkg.crates, (name, folder) => [name, within(folder)]),
      asks: named(pkg.asks, (name, folder) => [name, within(folder)]),
      tests: named(pkg.tests, (folder, features) => [within(folder), features]),
    })),
  };
}

const named = <T>(
  record: Record<string, T> | undefined,
  each: (key: string, value: T) => [string, T],
): Record<string, T> =>
  Object.fromEntries(
    Object.entries(record ?? {}).map(([key, value]) => each(key, value)),
  );

/**
 * The build scripts and proc macros this build left out, by its own
 * messages: the target folder also has what other features built.
 */
function unbuilt(
  units: ExpectedUnits | undefined,
  { packages }: Metadata,
  outputs: ReadonlyMap<string, BuildOutput>,
) {
  const owner = new Map(
    packages.flatMap(({ id, targets }) =>
      targets.map((target) => [target.src_path, id] as const),
    ),
  );
  const scripts = new Set<string>();
  const macros = new Set<string>();
  for (const unit of units?.units ?? []) {
    const built = outputs.get(owner.get(unit.src) ?? "");
    if (unit.kind === "script" && !built?.outDir) scripts.add(unit.package);
    if (unit.kind === "macro" && !built?.macros) macros.add(unit.crate);
  }
  return { scripts: [...scripts].sort(), macros: [...macros].sort() };
}

const NAMES = ["rust-project.json", ".rust-project.json"];

/**
 * Puts the project file where rust-analyzer looks first, in place of one
 * the repository has there; only ever in the run's copy. Returns how to
 * take it away again.
 */
export async function writeProjectFile(cwd: string, file: ProjectFile) {
  const remove = () =>
    Promise.all(
      NAMES.map((name) =>
        rm(join(cwd, name), { recursive: true, force: true }),
      ),
    );
  await remove();
  await writeFile(join(cwd, NAMES[0]!), JSON.stringify(file), {
    flag: "wx",
    mode: 0o600,
  });
  return remove;
}
