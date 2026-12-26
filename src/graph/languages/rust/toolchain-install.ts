// SPDX-License-Identifier: MIT
/**
 * C-43: the user's Rust toolchain (rust-analyzer, cargo, rustc), located and
 * asked about itself in a closed environment outside the project, and the
 * one rust-analyzer configuration every run uses.
 */
import { existsSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, delimiter, dirname, isAbsolute, join } from "node:path";
import {
  outsideTool,
  pathFolders,
  refusedTool,
  toolInsideCheckout,
  userEnvironment,
} from "../../../project/repository-programs.js";
import { rustupBehind } from "./cargo-run.js";
import { refusedToolchain, toolchainInside } from "./rustup-choice.js";
import { hashParts } from "../../../shared/identity.js";
import { runProcess, type ProcessResult } from "../../../backends/process.js";
import { errorLine } from "../../tool-message.js";
import type { Environment } from "./toolchain-script-variables.js";

export type Unavailable = {
  unavailable: string;
  /** Also for the next run on the same inputs (toolchain-crash.ts). */
  crashed?: true;
  /** rust-analyzer could not do with what it had. */
  unfit?: true;
};

export interface RustProbe {
  stamp: string;
  analyzerVersion: string;
  rustcVersion: string;
  /** The full `rustc -vV` and `cargo -vV` output from the trusted run. */
  identity: string;
  host: string;
  sysroot: string;
  /** The rustup toolchain every process is pinned to, when rustup manages it. */
  rustupToolchain?: string;
  configuration: string;
  /**
   * No root manifest: each root's own probe, by root folder (its stamp
   * covers that root's toolchain file). The fields above are the first's.
   */
  roots?: Record<string, RustProbe>;
}

export interface RustInstallation extends RustProbe {
  analyzer: string;
  cargo: string;
  rustc: string;
  cargoHome: string;
  /** Environment shared by every process (PATH, HOME, rustup's own). */
  base: Record<string, string>;
  /** Where Pymtheg was started: read only for what build scripts name. */
  user: Environment;
}

/** The rust-analyzer settings of the one configuration. */
export const ANALYZER_CONFIG = {
  cargo: {
    features: [],
    noDefaultFeatures: false,
    allTargets: true,
    buildScripts: { enable: true },
    sysroot: "discover",
  },
  procMacro: { enable: true },
  cfg: { setTest: true },
};

/** The route is a trusted project's alone (graphToolchains, shared/config.ts). */
const routeOf = (root: string) => ({ root, trusted: true });

/**
 * The trusted rust-analyzer: the setting's absolute path, or rust-analyzer
 * on the user's PATH. Not resolved through symlinks: a rustup proxy picks
 * the tool by the name it is run as.
 */
function locate(
  setting: unknown,
  env: Readonly<Record<string, string | undefined>>,
  checkout: string,
): { analyzer: string; cargo: string; rustc: string } | Unavailable {
  const path = pathFolders(env);
  const find = (name: string, folders: readonly string[], hint = "") => {
    const found = outsideTool(name, folders, routeOf(checkout));
    return "path" in found
      ? found.path
      : {
          unavailable: found.refused ?? `${name} was not found on PATH${hint}`,
        };
  };
  let analyzer: string | Unavailable;
  if (typeof setting === "string") {
    if (!isAbsolute(setting))
      return {
        unavailable: `graph.toolchain.rust is not absolute: ${setting}`,
      };
    try {
      if (!statSync(setting).isFile())
        return { unavailable: `${setting} is not a file` };
    } catch {
      return { unavailable: `${setting} does not exist` };
    }
    if (toolInsideCheckout(setting, checkout))
      return { unavailable: refusedTool("rust-analyzer", setting) };
    analyzer = setting;
  } else analyzer = find("rust-analyzer", path, ` (${addAnalyzer})`);
  if (typeof analyzer !== "string") return analyzer;
  // cargo and rustc beside rust-analyzer first (one toolchain), then PATH.
  const dirs = [dirname(analyzer), ...path];
  const cargo = find("cargo", dirs);
  const rustc = find("rustc", dirs);
  if (typeof cargo !== "string") return cargo;
  if (typeof rustc !== "string") return rustc;
  return { analyzer, cargo, rustc };
}

/** How a rustup user installs the missing tool; Pymtheg never installs it. */
const addAnalyzer = "rustup component add rust-analyzer";

/** What went wrong, in the tool's own words as they may be shown and kept. */
export const firstLine = (
  result: ProcessResult,
  shorten?: (text: string) => string,
) =>
  errorLine(result.stderr.trim() || result.stdout.trim(), shorten) ||
  // Nothing printed: how it ended, so a silent failure still says why.
  (result.signal
    ? `ended by ${result.signal}`
    : result.kind === "exited"
      ? `exited with code ${result.code} and printed nothing`
      : result.kind);
export const cancelled = (result: ProcessResult) => {
  if (result.kind === "cancelled") throw Error("Indexing was cancelled");
};

export function cargoHomeFor(
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (isAbsolute(env.CARGO_HOME ?? "")) return env.CARGO_HOME!;
  return isAbsolute(env.HOME ?? "") ? join(env.HOME!, ".cargo") : "";
}

/** The installation, asked of itself in a closed environment outside the project. */
export async function installation(
  setting: unknown,
  env: Readonly<Record<string, string | undefined>>,
  workDir: string,
  /** The folder it is for, and the checkout, whose folder that can be. */
  { root, checkout }: { root: string; checkout: string },
  signal?: AbortSignal,
  recorded?: RustProbe,
): Promise<RustInstallation | Unavailable> {
  const tools = locate(setting, env, checkout);
  if ("unavailable" in tools) return tools;
  const refused = refusedToolchain(checkout, root, env);
  if (refused) return { unavailable: refused };
  const own = [tools.analyzer, tools.cargo, tools.rustc];
  const folders = pathFolders(userEnvironment(routeOf(checkout), own, env));
  const scratch = join(workDir, "env");
  const home = env.HOME ?? "";
  const base: Record<string, string> = {
    // The toolchain first, then the user's own PATH: build scripts and
    // proc macros are linked with the system linker and may call cc,
    // pkg-config or cmake, as building the project would.
    PATH: [
      ...new Set([
        ...own.map((tool) => dirname(tool)).filter((d) => folders.includes(d)),
        ...folders.filter(Boolean),
      ]),
    ].join(delimiter),
    ...(isAbsolute(home) ? { HOME: home } : {}),
    ...(isAbsolute(env.RUSTUP_HOME ?? "")
      ? { RUSTUP_HOME: env.RUSTUP_HOME! }
      : {}),
    // The user's own toolchain choice, asked outside the project; replaced
    // below by the toolchain it names.
    ...(env.RUSTUP_TOOLCHAIN ? { RUSTUP_TOOLCHAIN: env.RUSTUP_TOOLCHAIN } : {}),
    CARGO_TERM_COLOR: "never",
    RUST_BACKTRACE: "0",
    // rustup never installs a toolchain or component on Pymtheg's behalf.
    RUSTUP_AUTO_INSTALL: "0",
  };
  const cargoHome = cargoHomeFor(env);
  if (!cargoHome)
    return {
      unavailable: "no crate cache location (CARGO_HOME or HOME unset)",
    };
  // A used route only checks inputs. In addition to PATH discovery, watch
  // the pinned tools behind rustup proxies and the user's rustup settings.
  const stamp = (sysroot: string, environment = base) => {
    const rustupHome =
      base.RUSTUP_HOME ?? (base.HOME ? join(base.HOME, ".rustup") : "");
    const paths = [
      tools.analyzer,
      tools.cargo,
      tools.rustc,
      ...["rust-analyzer", "cargo", "rustc"].map((name) =>
        join(sysroot, "bin", name),
      ),
      ...(rustupHome ? [join(rustupHome, "settings.toml")] : []),
      // The project's own toolchain choice (rustup reads it from the root).
      join(root, "rust-toolchain.toml"),
      join(root, "rust-toolchain"),
    ];
    return hashParts(
      JSON.stringify(environment),
      cargoHome,
      ...paths.map((path) => {
        try {
          const { dev, ino, size, mtimeNs, ctimeNs } = statSync(path, {
            bigint: true,
          });
          return [path, dev, ino, size, mtimeNs, ctimeNs].join(":");
        } catch {
          return `${path}:absent`;
        }
      }),
    );
  };
  const hasRustSrc = (sysroot: string) =>
    existsSync(join(sysroot, "lib", "rustlib", "src", "rust", "library"));
  if (recorded) {
    signal?.throwIfAborted();
    if (
      typeof recorded.sysroot !== "string" ||
      !isAbsolute(recorded.sysroot) ||
      stamp(recorded.sysroot) !== recorded.stamp ||
      !hasRustSrc(recorded.sysroot)
    )
      return { unavailable: "Rust toolchain installation changed" };
    return { ...recorded, ...tools, cargoHome, base, user: env };
  }
  await mkdir(scratch, { recursive: true, mode: 0o700 });
  const unpinned = { ...base };
  const ask = (command: string, args: string[], extra = {}, cwd = scratch) =>
    runProcess(command, args, {
      cwd,
      ...(signal ? { signal } : {}),
      env: { ...base, ...extra },
    });
  // Asked at the project root, so rustup applies the project's toolchain
  // file (as building the project would) when that toolchain is installed.
  // It says which rustc that is without running it, which its proxy would.
  const rustup = rustupBehind(tools.rustc);
  const which = rustup && (await ask(rustup, ["which", "rustc"], {}, root));
  if (which) cancelled(which);
  const chosen = which && which.stdout.trim();
  if (chosen && toolInsideCheckout(chosen, checkout))
    return { unavailable: toolchainInside(chosen) };
  const sysrootRun = await ask(tools.rustc, ["--print", "sysroot"], {}, root);
  cancelled(sysrootRun);
  if (sysrootRun.kind !== "exited" || sysrootRun.code !== 0)
    return {
      unavailable: /is not installed/.test(firstLine(sysrootRun))
        ? `the Rust toolchain rustup selects for this project is not installed (${firstLine(sysrootRun)}); Pymtheg never installs it`
        : `${tools.rustc} did not answer --print sysroot: ${firstLine(sysrootRun)}`,
    };
  const sysroot = sysrootRun.stdout.trim();
  if (toolInsideCheckout(sysroot, checkout))
    return { unavailable: toolchainInside(sysroot) };
  // rustup: pin every process to this toolchain (the project's choice, or
  // the user's), so every process of the run uses the same one. A toolchain rustup installed is named by
  // its folder under `toolchains/`; any other (`rustup toolchain link`, a
  // standalone install) is pinned by its sysroot path, which rustup accepts
  // as a toolchain and which a direct install ignores.
  const rustupToolchain =
    basename(dirname(sysroot)) === "toolchains" ? basename(sysroot) : undefined;
  base.RUSTUP_TOOLCHAIN = rustupToolchain ?? sysroot;
  const verbose = await ask(tools.rustc, ["-vV"]);
  cancelled(verbose);
  const host = /^host: (\S+)$/m.exec(verbose.stdout)?.[1];
  const release = /^release: (\S+)$/m.exec(verbose.stdout)?.[1];
  if (verbose.kind !== "exited" || verbose.code !== 0 || !host || !release)
    return {
      unavailable: `${tools.rustc} did not answer -vV: ${firstLine(verbose)}`,
    };
  if (!hasRustSrc(sysroot))
    return {
      unavailable: `rust-src is not installed for ${rustupToolchain ?? sysroot} (rustup component add rust-src)`,
    };
  const version = await ask(tools.analyzer, ["--version"]);
  cancelled(version);
  const analyzerVersion = version.stdout.trim().split("\n")[0] ?? "";
  if (
    version.kind !== "exited" ||
    version.code !== 0 ||
    !analyzerVersion.startsWith("rust-analyzer")
  )
    return {
      unavailable: `${tools.analyzer} did not answer --version: ${firstLine(version)} (${addAnalyzer})`,
    };
  const cargoVersion = await ask(tools.cargo, ["-vV"]);
  cancelled(cargoVersion);
  const identity = [
    verbose.stdout.trim(),
    cargoVersion.kind === "exited" && cargoVersion.code === 0
      ? cargoVersion.stdout.trim()
      : `cargo -vV did not answer: ${firstLine(cargoVersion)}`,
  ].join("\n");
  return {
    ...tools,
    analyzerVersion,
    stamp: stamp(sysroot, unpinned),
    rustcVersion: `rustc ${release}`,
    identity,
    host,
    sysroot,
    ...(rustupToolchain ? { rustupToolchain } : {}),
    configuration: `${host} (host), default features, all targets, cfg(test) on, build scripts and proc macros on, offline`,
    cargoHome,
    base,
    user: env,
  };
}
