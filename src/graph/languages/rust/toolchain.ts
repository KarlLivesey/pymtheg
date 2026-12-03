// SPDX-License-Identifier: MIT
/**
 * C-43: the opt-in Rust toolchain route. Locate the user's rust-analyzer,
 * cargo and rustc, run `rust-analyzer scip` on a copy of the project and keep
 * the index keyed by every input that determines it. Only for a project that
 * opted in (`graph.trust: "trusted"` or `graph.toolchain.rust`): running
 * rust-analyzer runs the project's build scripts and proc macros, as building
 * it would.
 *
 * Policy (decisions D17, D21, D22; docs/changes/C-43.md):
 * - offline (CARGO_NET_OFFLINE), never a download;
 * - one configuration: the host target, default features, all targets,
 *   cfg(test) on, build scripts and proc macros on; the rustup toolchain
 *   pinned to the one rustc answers with outside the project, so a
 *   rust-toolchain file in the project cannot pick or install another;
 * - the project is never written: rust-analyzer runs in a copy of the
 *   project (the snapshot's Rust files written over it), with a throwaway
 *   target directory and a crate-cache overlay per run, outside the project,
 *   removed afterwards;
 * - a closed environment, a bounded run and bounded output, cancellable
 *   through the index's signal (the process group is killed).
 * No sandbox.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import {
  chmod,
  copyFile,
  cp,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import {
  basename,
  delimiter,
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { toolInsideCheckout } from "../../../project/local-trust.js";
import { readScip, type ScipDocument } from "./scip.js";
import { selectedDocument, type SelectedTarget } from "./toolchain-join.js";
import { readToml } from "./toml.js";
import {
  applyRustInputs,
  nativeUnchanged,
  type VerifiedInputs,
} from "./toolchain-inputs.js";
import {
  runProcess,
  type ProcessClock,
  type ProcessResult,
} from "../../../backends/process.js";

/** Bumped whenever the route's run or its records change: old caches are not read. */
export const ROUTE_VERSION = "c43-11";
/** A bound on one rust-analyzer run; a project needing more is reported, not hung on. */
const RUN_LIMIT_MS = 60 * 60 * 1000;
/** rust-analyzer's own output (progress and duplicate-symbol reports). */
const OUTPUT_LIMIT = 256 * 1024 * 1024;
/** The SCIP index is read whole; a larger one is reported. */
const SCIP_LIMIT = 1024 * 1024 * 1024;
/** Cached indexes kept in the rebuildable folder. */
const KEEP = 2;

const standardImplToolchains = [
  {
    compiler: "48a229ceaefd4985c50990b14116b6d856af0985",
    analyzer: "rust-analyzer 1.98.1 (48a229c 2026-09-01)",
    hashes: {
      core: "95242eb094be9ab087c2bd9673736ff2125abb3430835e6a687d4aecf21625eb",
      alloc: "e3289c812f163ba94b10d43f7fa5ba3bf9133adeaaa7733c4d796380e9aeac1e",
    },
  },
  {
    compiler: "b940084d7eb6a299eb4bfeb8e34901bc051e7ac4",
    analyzer: "rust-analyzer 1.99.0 (b940084 2026-09-28)",
    hashes: {
      core: "e3e2314f58cede71077d46befcab3a381f2082130e0672b1bf01f79b5199347c",
      alloc: "3e9e19850a540af6378741210bdf62ef06946b1d0ba6ab34b1bb68330505bb72",
    },
  },
] as const;

// These SCIP descriptors name impl bodies in the verified sysroot sources.
// Other bare trait-impl owners still have no proof: a nominal owner and a
// blanket parameter can have the same spelling in a SCIP descriptor.
const standardImplSources = [
  {
    file: "core/src/convert/mod.rs",
    crate: "core",
    methods: [
      ["convert/impl#[T][`Into<U>`]into().", "convert::<T as Into<U>>::into"],
    ],
  },
  {
    file: "alloc/src/string.rs",
    crate: "alloc",
    methods: [
      [
        "string/impl#[T][ToString]to_string().",
        "string::<T as ToString>::to_string",
      ],
      [
        "string/impl#[String][Clone]clone().",
        "<string::String as Clone>::clone",
      ],
    ],
  },
] as const;

export type Unavailable = { unavailable: string };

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
}

export interface RustInstallation extends RustProbe {
  analyzer: string;
  cargo: string;
  rustc: string;
  cargoHome: string;
  /** Environment shared by every process (PATH, HOME, rustup's own). */
  base: Record<string, string>;
}

export async function verifiedStandardImpls(
  install: Pick<RustProbe, "sysroot" | "identity" | "analyzerVersion">,
  signal?: AbortSignal,
) {
  const methods = new Map<string, string>();
  const stamps: string[] = [];
  const commit = /^commit-hash: ([a-f0-9]{40})$/m.exec(install.identity)?.[1];
  const toolchain = standardImplToolchains.find(
    ({ compiler, analyzer }) =>
      compiler === commit && analyzer === install.analyzerVersion,
  );
  if (!toolchain) return { methods, stamp: "" };
  // Watch the verified inputs across the analyzer run as well as the read.
  const fileStamp = async (path: string) => {
    const { dev, ino, mtimeNs, ctimeNs } = await stat(path, { bigint: true });
    return [dev, ino, mtimeNs, ctimeNs].join(":");
  };
  for (const source of standardImplSources) {
    const path = join(
      install.sysroot,
      "lib/rustlib/src/rust/library",
      source.file,
    );
    try {
      const before = await fileStamp(path);
      const { hash } = await readCacheFile(path, 1024 * 1024, false, signal);
      if (
        hash !== toolchain.hashes[source.crate] ||
        before !== (await fileStamp(path))
      )
        continue;
      stamps.push(`${source.file}:${before}`);
    } catch {
      signal?.throwIfAborted();
      continue;
    }
    for (const [descriptor, target] of source.methods)
      methods.set(
        `rust-analyzer cargo ${source.crate} https://github.com/rust-lang/rust/library/${source.crate} ${descriptor}`,
        target,
      );
  }
  return { methods, stamp: stamps.join("\n") };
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

const find = (name: string, dirs: readonly string[]): string | undefined => {
  for (const dir of dirs) {
    if (!dir || !isAbsolute(dir)) continue;
    const path = join(dir, name);
    try {
      if (statSync(path).isFile()) return path;
    } catch {
      /* next */
    }
  }
  return undefined;
};

/**
 * The trusted rust-analyzer: the setting's absolute path, or rust-analyzer
 * on the user's PATH. Not resolved through symlinks: a rustup proxy picks
 * the tool by the name it is run as.
 */
function locate(
  setting: unknown,
  env: Readonly<Record<string, string | undefined>>,
): { analyzer: string; cargo: string; rustc: string } | Unavailable {
  const path = (env.PATH ?? "").split(delimiter);
  let analyzer: string | undefined;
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
    analyzer = setting;
  } else analyzer = find("rust-analyzer", path);
  if (!analyzer) return { unavailable: "rust-analyzer was not found on PATH" };
  // cargo and rustc beside rust-analyzer first (one toolchain), then PATH.
  const dirs = [dirname(analyzer), ...path];
  const cargo = find("cargo", dirs);
  const rustc = find("rustc", dirs);
  if (!cargo) return { unavailable: "cargo was not found on PATH" };
  if (!rustc) return { unavailable: "rustc was not found on PATH" };
  return { analyzer, cargo, rustc };
}

const firstLine = (result: ProcessResult) =>
  (result.stderr.trim() || result.stdout.trim()).split("\n")[0] ?? "";
const cancelled = (result: ProcessResult) => {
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
  root: string,
  signal?: AbortSignal,
  recorded?: RustProbe,
): Promise<RustInstallation | Unavailable> {
  const tools = locate(setting, env);
  if ("unavailable" in tools) return tools;
  // Guard discovery as well as explicit settings, before any version probe.
  // Keep the original invocation path: rustup proxies dispatch by basename.
  if (await toolInsideCheckout(tools.analyzer, root))
    return { unavailable: "rust-analyzer resolves inside the checkout" };
  const scratch = join(workDir, "env");
  const home = env.HOME ?? "";
  const base: Record<string, string> = {
    // The toolchain first, then the user's own PATH: build scripts and
    // proc macros are linked with the system linker and may call cc,
    // pkg-config or cmake, as building the project would.
    PATH: [
      ...new Set([
        dirname(tools.analyzer),
        dirname(tools.cargo),
        dirname(tools.rustc),
        ...(env.PATH ?? "").split(delimiter).filter((dir) => isAbsolute(dir)),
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
    ];
    return sha(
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
    return { ...recorded, ...tools, cargoHome, base };
  }
  await mkdir(scratch, { recursive: true });
  const unpinned = { ...base };
  const ask = (command: string, args: string[], extra = {}) =>
    runProcess(command, args, {
      cwd: scratch,
      timeoutMs: 120_000,
      ...(signal ? { signal } : {}),
      env: { ...base, ...extra },
    });
  const sysrootRun = await ask(tools.rustc, ["--print", "sysroot"]);
  cancelled(sysrootRun);
  if (sysrootRun.kind !== "exited" || sysrootRun.code !== 0)
    return {
      unavailable: `${tools.rustc} did not answer --print sysroot: ${firstLine(sysrootRun)}`,
    };
  const sysroot = sysrootRun.stdout.trim();
  // rustup: pin every process to this toolchain, so a toolchain file in the
  // project cannot choose another. A toolchain rustup installed is named by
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
      unavailable: `${tools.analyzer} did not answer --version: ${firstLine(version)}`,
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
  };
}

const sha = (...parts: (string | Uint8Array)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part).update("\u0000");
  return hash.digest("hex");
};

/** Directories never copied or listed: version control, build output, dependencies, Pymtheg's own. */
const skipped = (path: string, name: string, top: boolean) =>
  name === ".git" ||
  name === ".pymtheg" ||
  name === "node_modules" ||
  (top && name === "target") ||
  existsSync(join(path, "CACHEDIR.TAG"));

/**
 * Every project file the index does not capture, by path, size and
 * modification time: build scripts, `include_str!` and `include!` read them.
 * A changed time only costs a re-run.
 */
async function treeListing(
  root: string,
  captured: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<string> {
  const lines: string[] = [];
  const walk = async (dir: string, rel: string) => {
    signal?.throwIfAborted();
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      lines.push(`${rel}/\u0000unreadable`);
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const relative = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped(path, entry.name, rel === "")) await walk(path, relative);
      } else if (!captured.has(relative)) {
        try {
          const info = await stat(path);
          lines.push(`${relative}\u0000${info.size}\u0000${info.mtimeMs}`);
        } catch {
          lines.push(`${relative}\u0000missing`);
        }
      }
    }
  };
  await walk(root, "");
  return lines.join("\n");
}

/** Cargo can advance an offline Git dependency to a ref already in its cache. */
async function gitCacheState(root: string, signal?: AbortSignal) {
  const hash = createHash("sha256");
  const missing = (error: unknown) =>
    (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
  const entries = async (directory: string) => {
    signal?.throwIfAborted();
    const names = await readdir(directory, { withFileTypes: true }).catch(
      (error: unknown) => {
        if (missing(error)) return [];
        throw error;
      },
    );
    return names.sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
  };
  const record = (path: string, value: string) => {
    hash.update(relative(root, path)).update("\0").update(value).update("\0");
  };
  const file = async (path: string) => {
    const state = await readCacheFile(path, undefined, false, signal).catch(
      (error: unknown) => {
        if (missing(error)) return undefined;
        throw error;
      },
    );
    record(path, state?.hash ?? "absent");
  };
  const walk = async (directory: string) => {
    for (const entry of await entries(directory)) {
      if (entry.name.endsWith(".lock")) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) await walk(path);
      else await file(path);
    }
  };
  for (const entry of await entries(root)) {
    const database = join(root, entry.name);
    record(database, "database");
    if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
    for (const name of [
      "HEAD",
      "FETCH_HEAD",
      "packed-refs",
      "shallow",
      "config",
    ])
      await file(join(database, name));
    await walk(join(database, "refs"));
    await walk(join(database, "reftable"));
  }
  return hash.digest("hex");
}

/** Archive availability and mutable Git references in the crate cache. */
async function crateCacheState(
  cargoHome: string,
  lockText: string | undefined,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const registries: string[] = [];
  try {
    for (const dir of await readdir(join(cargoHome, "registry", "cache")))
      registries.push(join(cargoHome, "registry", "cache", dir));
  } catch {
    /* no cache */
  }
  const archives = new Set<string>();
  for (const dir of registries) {
    signal?.throwIfAborted();
    try {
      for (const name of await readdir(dir)) archives.add(name);
    } catch {
      /* unreadable */
    }
  }
  const gitDb = await gitCacheState(join(cargoHome, "git", "db"), signal);
  if (lockText === undefined)
    return `no Cargo.lock\n${[...archives].sort().join("\n")}\n${gitDb}`;
  const lines: string[] = [];
  for (const block of lockText.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = /^name = "([^"]+)"/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"/m.exec(block)?.[1];
    const source = /^source = "([^"]+)"/m.exec(block)?.[1];
    if (!name || !version || !source) continue;
    if (source.startsWith("git+")) lines.push(`${name} ${version} git`);
    else
      lines.push(
        `${name} ${version} ${archives.has(`${name}-${version}.crate`) ? 1 : 0}`,
      );
  }
  return `${lines.sort().join("\n")}\n${gitDb}`;
}

/** A copy of a directory tree as hard links; a plain copy across devices. */
async function linkTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name);
    const target = join(to, entry.name);
    if (entry.isDirectory()) await linkTree(source, target);
    else if (entry.isFile())
      try {
        await link(source, target);
      } catch {
        await cp(source, target);
      }
  }
}

/**
 * The run's own CARGO_HOME. The user's configuration is copied; the
 * registry index is hard-linked file by file (cargo may add cache files
 * there). The downloaded archives and git databases are symbolic links to
 * the user's own folders, not read-only copies: offline, cargo only reads
 * them, but nothing stops a build script that writes there. Crates are
 * extracted into the overlay.
 */
async function crateCacheOverlay(user: string, overlay: string): Promise<void> {
  await mkdir(join(overlay, "registry"), { recursive: true });
  await mkdir(join(overlay, "git"), { recursive: true });
  for (const name of ["config.toml", "config"])
    if (existsSync(join(user, name)))
      await cp(join(user, name), join(overlay, name));
  if (existsSync(join(user, "registry", "index")))
    await linkTree(
      join(user, "registry", "index"),
      join(overlay, "registry", "index"),
    );
  if (existsSync(join(user, "registry", "cache")))
    await symlink(
      join(user, "registry", "cache"),
      join(overlay, "registry", "cache"),
    );
  if (existsSync(join(user, "git", "db")))
    await symlink(join(user, "git", "db"), join(overlay, "git", "db"));
}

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
}

interface MetadataTarget {
  kind: string[];
  name: string;
  src_path: string;
  "required-features"?: string[];
  test?: boolean;
}
interface Metadata {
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
function selectedBinary(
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
function capturedBinaryInputs(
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
 * One build script or proc macro the run must produce, with the Cargo
 * identity its artifacts must show.
 */
export interface ExpectedUnit {
  kind: "script" | "macro";
  /** The package name: Cargo's per-unit folder, or its legacy `<name>-<hash>` prefix. */
  package: string;
  /** The target's crate name, in its library and fingerprint file names. */
  crate: string;
  /**
   * The target's root source. The unit's dep-info must list it, which
   * binds the unit to this package version and source, not another of
   * the same name.
   */
  src: string;
}

/** The build scripts and proc macros the run must produce. */
export interface ExpectedUnits {
  units: ExpectedUnit[];
  /** Cargo's working folder for local packages, against which their dep-info is relative. */
  root?: string | undefined;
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
function cargoFacts(metadata: Metadata, project: string): CargoFacts {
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
    procMacroPackages: sorted(procMacroPackages),
    procMacroTargets: sorted(procMacroTargets),
    libraryRoots: sorted(libraryRoots),
    ambiguousCrates: [...keys]
      .filter(([, n]) => n > 1)
      .map(([key]) => key)
      .sort(),
  };
}

/** The run's profile directories: `target/debug`, and `target/<triple>/debug` when a target is set. */
async function profileDirs(target: string): Promise<string[]> {
  const dirs = [join(target, "debug")];
  try {
    for (const entry of await readdir(target, { withFileTypes: true }))
      if (
        entry.isDirectory() &&
        entry.name !== "debug" &&
        existsSync(join(target, entry.name, "debug"))
      )
        dirs.push(join(target, entry.name, "debug"));
  } catch {
    /* no target directory */
  }
  return dirs;
}

/** A Cargo hash: unit folders, file-name suffixes and success fingerprints. */
const CARGO_HASH = /^[0-9a-f]{16}$/;

/**
 * The success fingerprint of a Cargo unit, or undefined when there is no
 * proof that it last finished. Cargo writes the 16-digit hash and then its
 * JSON after a unit succeeds, and empties the hash before rebuilding a stale
 * unit, so a failed rebuild leaves an empty hash beside the old artifacts.
 */
function successFingerprint(path: string) {
  try {
    const hashStat = lstatSync(path, { throwIfNoEntry: false });
    const jsonStat = lstatSync(`${path}.json`, { throwIfNoEntry: false });
    if (!hashStat?.isFile() || hashStat.size !== 16 || !jsonStat?.isFile())
      return undefined;
    const hash = readFileSync(path, "utf8");
    if (!CARGO_HASH.test(hash)) return undefined;
    const json = readFileSync(`${path}.json`, "utf8");
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
      return undefined;
    return { hash, json };
  } catch {
    return undefined;
  }
}

/**
 * The compiled build scripts a build-script run fingerprint depends on, as
 * their success hashes. Cargo records each dependency's fingerprint as a
 * 64-bit integer whose little-endian bytes are the dependency's hash file.
 */
function scriptBuildHashes(json: string) {
  const hashes = new Set<string>();
  for (const [, value] of json.matchAll(
    /\[\s*\d+\s*,\s*"build_script_build"\s*,\s*(?:true|false)\s*,\s*(\d+)\s*\]/g,
  )) {
    const number = BigInt(value!);
    if (number >= 1n << 64n) continue;
    const bytes = Buffer.alloc(8);
    bytes.writeBigUInt64LE(number);
    hashes.add(bytes.toString("hex"));
  }
  return hashes;
}

/** The sources a compiler dep-info file lists for its first output, or undefined without one. */
function depInfoSources(path: string) {
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 64 * 1024 * 1024) return undefined;
    const rule = readFileSync(path, "utf8").split("\n", 1)[0] ?? "";
    const separator = rule.indexOf(": ");
    if (separator < 0) return undefined;
    return (rule.slice(separator + 2).match(/(?:\\.|[^ \\])+/g) ?? []).map(
      (file) => file.replace(/\\(.)/g, "$1"),
    );
  } catch {
    return undefined;
  }
}

/** A Cargo unit Cargo proved complete, with its package and the sources it read. */
interface ProvenUnit {
  package: string;
  sources: string[];
}

/** The artifacts Cargo proved complete in the run's profiles, in either layout. */
interface CargoArtifacts {
  /** Every build-script stdout present, proved or not: their declared inputs. */
  outputs: { name: string; output: string }[];
  /** Build scripts that ran to success, with the compiled scripts they ran. */
  runs: { package: string; builds: Set<string> }[];
  /** Build scripts that compiled, by success hash. */
  compiled: (ProvenUnit & { hash: string })[];
  /** Proc-macro libraries that compiled. */
  macros: (ProvenUnit & { crate: string })[];
}

/** A proc-macro library's file name for its crate and Cargo hash. */
function macroLibrary(folder: string, crate: string, hash: string) {
  for (const file of [
    `lib${crate}-${hash}.so`,
    `lib${crate}-${hash}.dylib`,
    `${crate}-${hash}.dll`,
  ])
    if (lstatSync(join(folder, file), { throwIfNoEntry: false })?.isFile())
      return true;
  return false;
}

/**
 * Collect the completed build scripts and proc-macro libraries in the run's
 * Cargo profiles. Cargo's legacy layout keeps `build/<package>-<hash>`,
 * `deps` and `.fingerprint/<package>-<hash>`; its per-unit layout keeps the
 * fingerprint, the script's stdout and the compiler output together under
 * `build/<package>/<hash>`. A unit counts only with its success fingerprint
 * and its own artifacts.
 */
async function cargoArtifacts(target: string): Promise<CargoArtifacts> {
  const found: CargoArtifacts = {
    outputs: [],
    runs: [],
    compiled: [],
    macros: [],
  };
  const directories = async (path: string) =>
    (await readdir(path, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  const files = (path: string) => {
    try {
      return readdirSync(path, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  };
  const regularFile = (path: string) =>
    lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
  /** One unit's fingerprints, given where its output, dep-info and libraries live. */
  const unit = (
    pkg: string,
    hash: string,
    fingerprints: string,
    output: string,
    scriptDepInfo: string[],
    libraries: string,
  ) => {
    const run = successFingerprint(
      join(fingerprints, "run-build-script-build-script-build"),
    );
    if (run && regularFile(output))
      found.runs.push({ package: pkg, builds: scriptBuildHashes(run.json) });
    const build = successFingerprint(
      join(fingerprints, "build-script-build-script-build"),
    );
    const buildSources =
      build &&
      scriptDepInfo
        .map(depInfoSources)
        .find((sources) => sources !== undefined);
    if (build && buildSources)
      found.compiled.push({
        package: pkg,
        hash: build.hash,
        sources: buildSources,
      });
    for (const file of files(fingerprints)) {
      if (!file.startsWith("lib-") || file.endsWith(".json")) continue;
      const crate = file.slice(4).replace(/-/g, "_");
      if (!macroLibrary(libraries, crate, hash)) continue;
      if (!successFingerprint(join(fingerprints, file))) continue;
      const sources = depInfoSources(join(libraries, `${crate}-${hash}.d`));
      if (sources) found.macros.push({ package: pkg, crate, sources });
    }
  };
  for (const profile of await profileDirs(target)) {
    const build = join(profile, "build");
    for (const name of await directories(build)) {
      const folder = join(build, name);
      const legacyOutput = join(folder, "output");
      if (regularFile(legacyOutput))
        found.outputs.push({
          name: name.replace(/-[0-9a-f]{16}$/, ""),
          output: legacyOutput,
        });
      for (const hash of await directories(folder)) {
        if (!CARGO_HASH.test(hash)) continue;
        const dir = join(folder, hash);
        const stdout = join(dir, "run", "stdout");
        if (regularFile(stdout)) found.outputs.push({ name, output: stdout });
        const out = join(dir, "out");
        unit(
          name,
          hash,
          join(dir, "fingerprint"),
          stdout,
          [
            join(out, "build_script_build.d"),
            join(out, `build_script_build-${hash}.d`),
          ],
          out,
        );
      }
    }
    const fingerprints = join(profile, ".fingerprint");
    for (const dir of await directories(fingerprints)) {
      const match = /^(.+)-([0-9a-f]{16})$/.exec(dir);
      if (!match) continue;
      const [, pkg, hash] = match as unknown as [string, string, string];
      unit(
        pkg,
        hash,
        join(fingerprints, dir),
        join(build, dir, "output"),
        [join(build, dir, `build_script_build-${hash}.d`)],
        join(profile, "deps"),
      );
    }
  }
  return found;
}

/**
 * Expected build scripts that did not finish and expected proc macros that
 * were not built (rust-analyzer can return 0 when either fails). Each
 * expected unit needs its own proof: a success fingerprint in a unit of its
 * package, whose dep-info lists the target's root source (so another version,
 * or another package with the same crate name, does not stand in for it).
 * A build-script run counts when its fingerprint names a compiled script
 * proved for that source. Missing or unreadable evidence leaves it unfinished.
 */
export async function unfinished(target: string, units: ExpectedUnits) {
  const found = await cargoArtifacts(target);
  const expected = (src: string) => {
    const want = resolve(src);
    let real: string | undefined;
    return (sources: string[]) =>
      sources.some((file) => {
        // Cargo gives rustc local sources relative to the workspace root.
        const path = isAbsolute(file)
          ? resolve(file)
          : units.root !== undefined
            ? resolve(units.root, file)
            : undefined;
        if (path === undefined) return false;
        if (path === want) return true;
        try {
          real ??= realpathSync(want);
          return realpathSync(path) === real;
        } catch {
          return false;
        }
      });
  };
  const scripts = new Set<string>();
  const macros = new Set<string>();
  for (const unit of units.units) {
    const lists = expected(unit.src);
    if (unit.kind === "script") {
      const compiled = new Set(
        found.compiled
          .filter((c) => c.package === unit.package && lists(c.sources))
          .map((c) => c.hash),
      );
      const ran = found.runs.some(
        (run) =>
          run.package === unit.package &&
          [...run.builds].some((hash) => compiled.has(hash)),
      );
      if (!ran) scripts.add(`build script of ${unit.package} did not finish`);
    } else if (
      !found.macros.some(
        (m) =>
          m.package === unit.package &&
          m.crate === unit.crate &&
          lists(m.sources),
      )
    )
      macros.add(unit.crate);
  }
  return { scripts: [...scripts].sort(), macros: [...macros].sort() };
}

interface CargoUnit {
  pkg_id: string;
  target: MetadataTarget;
  mode: string;
  platform: string | null;
  features: string[];
  dependencies: { index: number }[];
}

function sameMacroTarget(actual: MetadataTarget, expected: MetadataTarget) {
  return (
    actual.name === expected.name &&
    actual.src_path === expected.src_path &&
    actual.kind.length === 1 &&
    actual.kind[0] === "proc-macro"
  );
}

/**
 * In a complete all-targets check, a workspace proc macro with no incoming
 * unit edge is checked as a root. No selected consumer needs its dylib.
 * Cargo represents the library's test harness as a second check root.
 */
async function metadataOnlyMacros(
  metadata: Metadata,
  names: string[],
  project: string,
  capturedSources: ReadonlyMap<string, string>,
  targetDir: string,
  cargo: string,
  options: Parameters<typeof runProcess>[2],
): Promise<boolean> {
  try {
    if (metadata.workspace_root !== project || !metadata.resolve) return false;
    const candidates = new Map<string, MetadataTarget>();
    const packages = new Set(metadata.packages.map((pkg) => pkg.id));
    if (packages.size !== metadata.packages.length) return false;
    const members = new Set(metadata.workspace_members);
    const nodes = new Set(metadata.resolve.nodes.map((node) => node.id));
    const consumedPackages = new Set(
      metadata.resolve.nodes.flatMap((node) => node.deps.map((dep) => dep.pkg)),
    );
    for (const name of names) {
      const matches = metadata.packages.flatMap((pkg) =>
        pkg.targets
          .filter((target) => target.name.replace(/-/g, "_") === name)
          .map((target) => ({ pkg, target })),
      );
      const match = matches[0];
      if (!match || matches.length !== 1) return false;
      const { pkg, target } = match;
      if (
        !members.has(pkg.id) ||
        !nodes.has(pkg.id) ||
        consumedPackages.has(pkg.id) ||
        target.kind.length !== 1 ||
        target.kind[0] !== "proc-macro" ||
        typeof target.test !== "boolean" ||
        !confinedFile(target.src_path) ||
        capturedSources.get(target.src_path) !==
          readFileSync(target.src_path, "utf8")
      )
        return false;
      candidates.set(pkg.id, target);
    }
    if (candidates.size !== names.length) return false;

    const command = [
      "check",
      "--offline",
      "--locked",
      "--workspace",
      "--all-targets",
    ];
    const env = { ...options.env, CARGO_TARGET_DIR: targetDir };
    // Match the implicit host build. An explicit --target <host> changes
    // Cargo's host/dependency flags and output layout.
    const result = await runProcess(
      cargo,
      ["-Zunstable-options", ...command, "--unit-graph"],
      { ...options, env: { ...env, RUSTC_BOOTSTRAP: "1" } },
    );
    cancelled(result);
    if (result.kind !== "exited" || result.code !== 0) return false;
    const graph = JSON.parse(result.stdout) as {
      version: number;
      units: CargoUnit[];
      roots: number[];
    };
    if (
      graph.version !== 1 ||
      !Array.isArray(graph.units) ||
      !Array.isArray(graph.roots)
    )
      return false;
    const validIndex = (index: number) =>
      Number.isInteger(index) && index >= 0 && index < graph.units.length;
    const roots = new Set(graph.roots);
    if (roots.size !== graph.roots.length || !graph.roots.every(validIndex))
      return false;
    const incoming = new Set<number>();
    for (const unit of graph.units) {
      if (!packages.has(unit.pkg_id) || !Array.isArray(unit.dependencies))
        return false;
      for (const dep of unit.dependencies) {
        if (!validIndex(dep.index)) return false;
        incoming.add(dep.index);
      }
    }
    const featureKey = (features: string[]) => {
      if (
        !Array.isArray(features) ||
        features.some((value) => typeof value !== "string")
      )
        throw Error("invalid Cargo features");
      return JSON.stringify([...features].sort());
    };
    const features = new Map<string, string>();
    for (const [packageId, target] of candidates) {
      const units = graph.units
        .map((unit, index) => ({ unit, index }))
        .filter(
          ({ unit }) =>
            unit.pkg_id === packageId &&
            unit.target.kind.includes("proc-macro"),
        );
      const expectedCount = target.test ? 2 : 1;
      if (units.length !== expectedCount) return false;
      const key = featureKey(units[0]!.unit.features);
      if (
        !units.every(
          ({ unit, index }) =>
            sameMacroTarget(unit.target, target) &&
            unit.mode === "check" &&
            unit.platform === null &&
            roots.has(index) &&
            !incoming.has(index) &&
            featureKey(unit.features) === key,
        )
      )
        return false;
      features.set(packageId, key);
    }

    // Use isolated outputs after analyzer diagnostics. A successful check
    // confirms completion for both the library and its selected test unit.
    const check = await runProcess(
      cargo,
      [...command, "--message-format=json"],
      {
        ...options,
        env,
      },
    );
    cancelled(check);
    if (check.kind !== "exited" || check.code !== 0) return false;
    const completed = new Map<string, Set<boolean>>();
    const files = new Set<string>();
    let finished = false;
    for (const line of check.stdout.trim().split("\n")) {
      if (finished) return false;
      const message = JSON.parse(line);
      if (message.reason === "build-finished") {
        finished = message.success === true;
        if (!finished) return false;
        continue;
      }
      if (
        message.reason !== "compiler-artifact" ||
        !message.target.kind.includes("proc-macro")
      )
        continue;
      const packageId: string = message.package_id;
      const candidate = candidates.get(packageId);
      if (!candidate) continue;
      const test: unknown = message.profile.test;
      const path: unknown = message.filenames?.[0];
      const seen = completed.get(packageId) ?? new Set<boolean>();
      if (
        !sameMacroTarget(message.target, candidate) ||
        featureKey(message.features) !== features.get(packageId) ||
        typeof test !== "boolean" ||
        (test && !candidate.test) ||
        seen.has(test) ||
        !Array.isArray(message.filenames) ||
        message.filenames.length !== 1 ||
        typeof path !== "string" ||
        dirname(path) !== join(targetDir, "debug", "deps") ||
        !path.endsWith(".rmeta") ||
        !confinedFile(path) ||
        files.has(path)
      )
        return false;
      files.add(path);
      seen.add(test);
      completed.set(packageId, seen);
    }
    return (
      finished &&
      [...candidates].every(
        ([packageId, target]) =>
          completed.get(packageId)?.size === (target.test ? 2 : 1) &&
          confinedFile(target.src_path) &&
          readFileSync(target.src_path, "utf8") ===
            capturedSources.get(target.src_path),
      )
    );
  } catch {
    options.signal?.throwIfAborted();
    return false;
  }
}

/**
 * C-43 review: the files where a proc macro failed to expand (it panicked,
 * was not built or could not be loaded), from `rust-analyzer diagnostics`.
 * The SCIP index does not carry diagnostics, and rust-analyzer exits 0 and
 * logs nothing when a proc macro panics. A link in such a file may name the
 * wrong item, so its answers are withheld.
 */
export function procMacroFailures(
  output: string,
  project: string,
): { files: Map<string, string>; complete: boolean } {
  const files = new Map<string, string>();
  const line =
    /file (.+?): Error Ra\("macro-error", Error\) from LineCol \{ line: (\d+)[^}]*\} to LineCol \{[^}]*\}: (.*)$/;
  const lines = output.trimEnd().split(/\r?\n|\r/);
  for (const text of lines) {
    const match = line.exec(text);
    if (!match) continue;
    const [, path, row, message] = match;
    if (!/proc[- ]macro/i.test(message!)) continue;
    const rel = path!.startsWith(project + sep)
      ? path!.slice(project.length + 1)
      : path!;
    if (!files.has(rel))
      files.set(rel, `${message!.trim()} (line ${Number(row) + 1})`);
  }
  return { files, complete: lines.at(-1) === "diagnostic scan complete" };
}

export interface AnalyzerRun {
  scip: Uint8Array;
  /** The index, decoded (sixth review D: only a readable index is cached). */
  documents: ScipDocument[];
  /** Why the index is partial; empty when it is complete. */
  partial: string[];
  /** Files whose answers are withheld (a proc macro failed there), with why. */
  withheld: Record<string, string>;
  /** The build target the run used: the host, or `[build] target`. */
  target: string;
  /**
   * The cfg flags the Cargo configuration's rustflags add, as Cargo applies
   * them (`cargo rustc --print cfg` with and without the rustflags).
   */
  cfgFlags: string[];
  facts: CargoFacts;
  /** Read from the rebuildable folder, not run (inputs unchanged). */
  cached: boolean;
  /** Digest of the exact metadata and SCIP bytes used by a cached result. */
  cacheIdentity?: string;
  key: string;
  /** An observation only. */
  elapsedMs: number;
}

/** Test hooks: a controlled clock and run limit (the timeout path). */
export interface RunControls {
  clock?: ProcessClock;
  limitMs?: number;
  /** The output limit (tests: the over-limit path without 256 MiB). */
  outputLimit?: number;
  /** Test handshake after each bounded SCIP cache read. */
  cacheRead?: (bytesRead: number) => void | Promise<void>;
  /**
   * Tests only (design B's oracle): run without the default features, so a
   * test can compare the answers of two configurations. Never set by the
   * product, which always runs one recorded configuration.
   */
  noDefaultFeatures?: boolean;
}

/**
 * A folder outside the checkout as the key sees it: every file’s path,
 * size and time, and the content hash of its Rust and Cargo files, as the
 * checkout’s own files enter the key. `target/` and `.git` are skipped; a
 * symbolic link is recorded by where it points, never followed.
 */
function folderListing(root: string): string {
  const hash = createHash("sha256");
  const walk = (dir: string, rel: string): void => {
    let names: string[];
    try {
      names = readdirSync(dir).sort();
    } catch {
      hash.update(`${rel}\u0000unreadable\n`);
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      const at = rel ? `${rel}/${name}` : name;
      const info = lstatSync(path, { throwIfNoEntry: false });
      if (!info) continue;
      if (info.isSymbolicLink()) {
        let to = "";
        try {
          to = readlinkSync(path);
        } catch {
          to = "unreadable";
        }
        hash.update(`${at}\u0000link\u0000${to}\n`);
      } else if (info.isDirectory()) {
        if (name === "target" || name === ".git") continue;
        walk(path, at);
      } else if (info.isFile()) {
        let content = "";
        if (/\.(rs|toml|lock)$/.test(name))
          try {
            content = createHash("sha256")
              .update(readFileSync(path))
              .digest("hex");
          } catch {
            content = "unreadable";
          }
        hash.update(
          `${at}\u0000${info.size}\u0000${info.mtimeMs}\u0000${content}\n`,
        );
      }
    }
  };
  walk(root, "");
  return hash.digest("hex");
}

/**
 * Every `path = "…"` and `[workspace] members` entry a captured manifest
 * names, with the manifest's folder (relative to the project root); and
 * every `path = "…"` (a `[patch]`) and `paths = […]` entry a captured
 * Cargo configuration names, relative to the folder holding its `.cargo`
 * (as Cargo reads them; Opus review of 3d7fe37e).
 */
export function pathDependencies(
  contexts: readonly { path: string; text?: string | undefined }[],
): { base: string; value: string }[] {
  const out: { base: string; value: string }[] = [];
  const string = String.raw`"(?:[^"\\\n]|\\.)*"|'[^'\n]*'`;
  for (const manifest of contexts) {
    if (!manifest.text) continue;
    const config = /(^|\/)\.cargo\/config(\.toml)?$/.test(manifest.path);
    if (!config && !/(^|\/)Cargo\.toml$/.test(manifest.path)) continue;
    const base = config
      ? dirname(dirname(manifest.path))
      : dirname(manifest.path);
    const named = [
      ...[
        ...manifest.text.matchAll(
          new RegExp(String.raw`\bpath\s*=\s*(${string})`, "g"),
        ),
      ].map((m) => tomlString(m[1]!)),
      ...[
        ...manifest.text.matchAll(
          config
            ? /\bpaths\s*=\s*\[([^\]]*)\]/g
            : /\bmembers\s*=\s*\[([^\]]*)\]/g,
        ),
      ].flatMap((m) =>
        [...m[1]!.matchAll(new RegExp(string, "g"))].map((x) =>
          tomlString(x[0]),
        ),
      ),
    ];
    for (const value of named) if (value) out.push({ base, value });
  }
  return out;
}

/** What a run is prepared from, before anything runs (cheap checks only). */
export interface PreparedRun {
  /**
   * A hash of the Cargo configuration outside the project that the run
   * reads: the user's (copied into the run's crate cache) and any
   * `.cargo/config(.toml)` in a folder above the run. Only the hash is kept.
   */
  outside: string;
  manifest?: string;
  /** Direct, alias-only Cargo configs eligible for the metadata-only proof. */
  macroConfigs?: string;
  /** C-109: the owner's declared compiler inputs, verified for this key. */
  inputs?: VerifiedInputs;
}

const checkoutRelative = (path: string) =>
  !/[:\\\0]/.test(path) &&
  path.split("/").every((part) => part && part !== "." && part !== "..");

function confinedFile(path: string): boolean {
  try {
    return lstatSync(path).isFile() && realpathSync(path) === path;
  } catch {
    return false;
  }
}

/** Use the same captured selection in the command preflight and analysis. */
export function manifestPlan(
  root: string,
  contexts: readonly { path: string; text?: string | undefined }[],
  selection?: string,
): Pick<PreparedRun, "manifest"> | Unavailable {
  if (contexts.some((file) => file.path === "Cargo.toml")) return {};
  if (selection === undefined)
    return { unavailable: "no Cargo.toml at the project root" };
  if (!checkoutRelative(selection) || !selection.endsWith("/Cargo.toml"))
    return {
      unavailable:
        "graph.rustManifest must name a checkout-relative Cargo.toml",
    };
  const path = join(root, selection);
  if (
    existsSync(join(root, "Cargo.toml")) ||
    !contexts.some(
      (file) => file.path === selection && file.text !== undefined,
    ) ||
    !confinedFile(path)
  )
    return {
      unavailable: "graph.rustManifest must name a confined captured manifest",
    };
  return { manifest: selection };
}

/** Verify and hash the direct Cargo config inputs, with no includes. */
function directCargoConfigKey(
  root: string,
  manifest: string,
  workDir: string,
  cargoHome: string,
  { run, aliasOnly }: { run?: string; aliasOnly?: boolean } = {},
): string | Unavailable {
  const names = ["config", "config.toml"];
  const filesIn = (dir: string) => {
    if (aliasOnly && hasAnalyzerProjectAt(dir))
      throw Error("rust-analyzer project override");
    return names.map((name) => join(dir, ".cargo", name));
  };
  const paths: (string | undefined)[] = [];
  try {
    for (let dir = dirname(join(root, manifest)); ; dir = dirname(dir)) {
      paths.push(...filesIn(dir));
      if (dir === root) break;
    }
    // Cargo sees the run folder between the checkout copy and workDir. It
    // does not exist in preflight, so both of its expected files are absent.
    paths.push(...(run ? filesIn(run) : [undefined, undefined]));
    for (let dir = realpathSync(workDir); ; dir = dirname(dir)) {
      paths.push(...filesIn(dir));
      if (dirname(dir) === dir) break;
    }
    paths.push(...names.map((name) => join(cargoHome, name)));
  } catch {
    return {
      unavailable:
        "the selected Rust manifest's Cargo config paths could not be verified",
    };
  }

  const digests: string[] = [];
  const unreadable = {
    unavailable:
      "the selected Rust manifest requires readable, regular Cargo config files with supported TOML",
  };
  for (const path of paths) {
    let fd: number | undefined;
    try {
      if (path !== undefined)
        fd = openSync(
          path,
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return unreadable;
    }
    if (fd === undefined) {
      digests.push("absent");
      continue;
    }
    try {
      if (
        !fstatSync(fd).isFile() ||
        (aliasOnly && realpathSync(path!) !== path)
      )
        return unreadable;
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(readFileSync(fd));
      const config = readToml(text);
      if (!config) return unreadable;
      if (Object.hasOwn(config, "include"))
        return {
          unavailable:
            "Cargo config includes are unsupported for a selected Rust manifest",
        };
      if (aliasOnly && Object.keys(config).some((key) => key !== "alias"))
        return unreadable;
      digests.push(sha(text));
    } catch {
      return unreadable;
    } finally {
      closeSync(fd);
    }
  }
  return sha(...digests);
}

/**
 * The checks a run makes before it starts, shared with the warm query's key
 * (fifth review): a rust-project.json, and the hash of what the run reads
 * outside the checkout. The build target and the effective cfg flags are
 * Cargo's own answers, asked in the run (Sol review of 3d7fe37e, item 6);
 * every configuration text they come from is in the key.
 */
export function prepareRun(
  root: string,
  install: Pick<RustInstallation, "cargoHome">,
  contexts: readonly { path: string; text?: string | undefined }[],
  workDir: string,
  manifest?: string,
): PreparedRun | Unavailable {
  if (existsSync(join(root, "rust-project.json")))
    return {
      unavailable:
        "the project has a rust-project.json, which rust-analyzer reads instead of Cargo.toml; the route supports Cargo projects only",
    };
  if (manifest) {
    if (!install.cargoHome)
      return {
        unavailable: "no crate cache location (CARGO_HOME or HOME unset)",
      };
    if (hasAnalyzerProject(root, manifest))
      return {
        unavailable:
          "the selected Rust manifest has a rust-analyzer project override",
      };
    const outside = directCargoConfigKey(
      root,
      manifest,
      workDir,
      install.cargoHome,
    );
    return typeof outside === "string" ? { manifest, outside } : outside;
  }
  const read = (path: string) => {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };
  // Cargo reads `.cargo/config` and `.cargo/config.toml` in every folder
  // above the run's copy of the project, then its CARGO_HOME (the user's,
  // copied); every such text is in the key.
  const read2: (string | undefined)[] = [];
  for (let dir = resolve(workDir); ; dir = dirname(dir)) {
    read2.push(
      read(join(dir, ".cargo", "config")),
      read(join(dir, ".cargo", "config.toml")),
    );
    if (dirname(dir) === dir) break;
  }
  const userPlain = read(join(install.cargoHome, "config"));
  const userToml = read(join(install.cargoHome, "config.toml"));
  // Sixth review E: what the run depends on outside the checkout. Every
  // `path = "…"` and every `[workspace] members` entry the captured
  // manifests name that resolves outside the root: whether it exists, and
  // every file in it (hashed with the rest; never stored or printed).
  // Manager’s review of 90c66e77, item 7: an edit to such a dependency’s
  // sources changes the key, as an edit in the checkout does; a dependency
  // it names outside the root in turn is followed too.
  const outsideDependencies: string[] = [];
  const queue = pathDependencies(contexts).map(({ base, value }) =>
    resolve(root, base, value.replace(/[*?[].*$/, "")),
  );
  const visited = new Set<string>();
  while (queue.length) {
    const at = queue.shift()!;
    const inside = relative(root, at);
    if (!inside.startsWith("..") && !isAbsolute(inside)) continue;
    if (visited.has(at)) continue;
    visited.add(at);
    const folder = statSync(at, { throwIfNoEntry: false })?.isDirectory();
    const cargo = folder ? read(join(at, "Cargo.toml")) : read(at);
    outsideDependencies.push(
      `${at}\u0000${existsSync(at)}\u0000${cargo === undefined ? "\u0000absent" : sha(cargo)}\u0000${folder ? folderListing(at) : ""}`,
    );
    if (folder && cargo !== undefined)
      for (const { value } of pathDependencies([
        { path: "Cargo.toml", text: cargo },
      ]))
        queue.push(resolve(at, value.replace(/[*?[].*$/, "")));
  }
  const macroConfigs = directCargoConfigKey(
    root,
    "Cargo.toml",
    workDir,
    install.cargoHome,
    { aliasOnly: true },
  );
  return {
    ...(typeof macroConfigs === "string" ? { macroConfigs } : {}),
    outside: sha(
      ...[...read2, userPlain, userToml].map((text) => text ?? "\u0000absent"),
      ...outsideDependencies.sort(),
    ),
  };
}

const hasAnalyzerProjectAt = (dir: string) =>
  ["rust-project.json", ".rust-project.json"].some((file) =>
    existsSync(join(dir, file)),
  );

function hasAnalyzerProject(root: string, manifest: string): boolean {
  for (let dir = dirname(join(root, manifest)); ; dir = dirname(dir)) {
    if (hasAnalyzerProjectAt(dir)) return true;
    if (dir === root) return false;
  }
}

/**
 * The route's key for this snapshot: the route and tool versions, the
 * configuration and build target, the Cargo configuration outside the
 * project (hashed), every captured manifest, lockfile and Cargo
 * configuration, every captured Rust file's path and content hash, every
 * other project file's path, size and time, and the crate cache state.
 */
export async function routeKey(
  root: string,
  install: RustInstallation,
  sources: readonly { path: string; hash: string }[],
  contexts: readonly { path: string; text?: string | undefined }[],
  prepared: PreparedRun,
  signal?: AbortSignal,
) {
  const captured = new Set([
    ...sources.map((file) => file.path),
    ...contexts.map((file) => file.path),
  ]);
  const manifest = prepared.manifest;
  const lock = contexts.find((file) => file.path === lockPath(manifest))?.text;
  const crateCache = await crateCacheState(install.cargoHome, lock, signal);
  const standardImpls = await verifiedStandardImpls(install, signal);
  const key = sha(
    ROUTE_VERSION,
    ...(manifest === undefined ? [] : ["c75-3", manifest]),
    ...(prepared.macroConfigs ? ["c80", prepared.macroConfigs] : []),
    // C-109: absent without declared inputs, so such a key is unchanged.
    ...(prepared.inputs ? ["c109", prepared.inputs.fingerprint] : []),
    ...(standardImpls.methods.size
      ? [
          "standard-impls",
          standardImpls.stamp,
          JSON.stringify([...standardImpls.methods]),
        ]
      : []),
    install.analyzer,
    install.analyzerVersion,
    install.stamp,
    install.rustcVersion,
    install.identity,
    install.sysroot,
    install.configuration,
    JSON.stringify(ANALYZER_CONFIG),
    install.cargoHome,
    prepared.outside,
    ...[...contexts]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map(
        (file) =>
          `${file.path}\u0000${file.text === undefined ? "\u0000absent" : sha(file.text)}`,
      ),
    ...[...sources]
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .map((file) => `${file.path}\u0000${file.hash}`),
    await treeListing(root, captured, signal),
    crateCache,
  );
  return { key, crateCache, ...prepared, standardImpls };
}

const lockPath = (manifest?: string) =>
  manifest === undefined
    ? "Cargo.lock"
    : posix.join(posix.dirname(manifest), "Cargo.lock");

/**
 * A TOML string value written on one line (sixth review C): a basic string
 * (`"…"`, with escapes), a literal string (`'…'`), or either triple-quoted
 * form closed on the same line; a trailing comment is allowed. Undefined for
 * anything else (an array, a bare word, a string left open).
 */
export function tomlString(text: string): string | undefined {
  const comment = String.raw`\s*(?:#.*)?$`;
  const literal =
    new RegExp(String.raw`^'''([\s\S]*?)'''${comment}`).exec(text)?.[1] ??
    new RegExp(String.raw`^'([^'\n]*)'${comment}`).exec(text)?.[1];
  if (literal !== undefined) return literal;
  const basic =
    new RegExp(String.raw`^"""([\s\S]*?)"""${comment}`).exec(text)?.[1] ??
    new RegExp(String.raw`^"((?:[^"\\\n]|\\.)*)"${comment}`).exec(text)?.[1];
  if (basic === undefined) return undefined;
  try {
    return JSON.parse(`"${basic.replace(/\n/g, "\\n")}"`) as string;
  } catch {
    return undefined;
  }
}

/** A lock the operating system owns, held while a run's folder is in use. */
type RunLock = { close(): void };
function lockRun(path: string): RunLock | undefined {
  try {
    const { DatabaseSync } = process.getBuiltinModule(
      "node:sqlite",
    ) as typeof import("node:sqlite");
    const db = new DatabaseSync(path);
    db.exec("PRAGMA busy_timeout=0");
    db.exec("BEGIN IMMEDIATE");
    return {
      close: () => {
        try {
          if (db.isTransaction) db.exec("ROLLBACK");
          db.close();
        } catch {
          /* closed */
        }
      },
    };
  } catch {
    return undefined;
  }
}

/**
 * Removes a run folder: write permission is added to its directories first
 * when a plain removal fails (a read-only checkout's copy, read-only crate
 * sources). Never throws: a folder it cannot remove is left for the next
 * run's sweep, and the run's own outcome stands.
 */
export async function removeRun(path: string): Promise<boolean> {
  try {
    await rm(path, { recursive: true, force: true });
    return true;
  } catch {
    /* add write permission and retry */
  }
  const open = async (dir: string): Promise<void> => {
    try {
      await chmod(dir, 0o700);
    } catch {
      /* not ours */
    }
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries)
      if (entry.isDirectory()) await open(join(dir, entry.name));
  };
  await open(path);
  try {
    await rm(path, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Removes run folders left by a run that is no longer live: one killed, or
 * one whose cleanup failed. A live run holds a lock the operating system
 * releases when its process ends (`run-<id>.lock`); a folder whose lock can
 * be taken, or that has none, belongs to no live run.
 */
export async function sweepStaleRuns(workDir: string): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(workDir);
  } catch {
    return 0;
  }
  for (const name of names) {
    if (!/^run-[0-9a-f-]{36}$/.test(name)) continue;
    const lockPath = join(workDir, `${name}.lock`);
    const lock = existsSync(lockPath) ? lockRun(lockPath) : { close() {} };
    if (!lock) continue; // held: a live run
    try {
      if (await removeRun(join(workDir, name))) removed++;
    } finally {
      lock.close();
    }
    await rm(lockPath, { force: true }).catch(() => {});
  }
  return removed;
}

/**
 * Copies the project for a run (C-43 review): directories and regular files
 * only, owner-writable; a FIFO, socket or device is not copied; a symbolic
 * link is copied only when it resolves inside the project, as a relative
 * link inside the copy; an unreadable file or folder is left out. Returns
 * what was left out. The snapshot's Rust files are written over the copy
 * afterwards, so an unreadable Rust file the index captured is still there.
 */
export async function copyProject(
  root: string,
  to: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const left: string[] = [];
  const inside = (path: string) => path === root || path.startsWith(root + sep);
  const walk = async (dir: string, rel: string, out: string) => {
    signal?.throwIfAborted();
    await mkdir(out, { recursive: true, mode: 0o700 });
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      left.push(`${rel || "."}/ (unreadable)`);
      return;
    }
    for (const entry of entries) {
      const source = join(dir, entry.name);
      const target = join(out, entry.name);
      const path = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!skipped(source, entry.name, rel === ""))
          await walk(source, path, target);
      } else if (entry.isFile()) {
        try {
          const mode = (await lstat(source)).mode;
          await copyFile(source, target);
          await chmod(target, 0o600 | (mode & 0o111));
        } catch {
          left.push(`${path} (unreadable)`);
        }
      } else if (entry.isSymbolicLink()) {
        const real = await realpath(source).catch(() => null);
        if (real && inside(real)) {
          const there = join(to, relative(root, real));
          await symlink(relative(dirname(target), there) || ".", target);
        } else left.push(`${path} (a link out of the project)`);
      } else left.push(`${path} (not a file or folder)`);
    }
  };
  await walk(root, "", to);
  return left;
}

/**
 * What a run resolved outside the checkout and the crate cache (Sol review
 * of 3d7fe37e, item 3): every package folder `cargo metadata` reports
 * after overrides (a `[patch]`, a `paths` override, a vendor directory, a
 * path dependency), and every file or folder a build script declared with
 * `rerun-if-changed`. Recorded with the cached index; the key it is
 * reported under follows their content now.
 */
export interface ResolvedInputs {
  folders: string[];
  files: string[];
}

/** The fingerprint of resolved inputs as they are now. */
export function inputsFingerprint(inputs: ResolvedInputs): string {
  const fileListing = (path: string): string => {
    const info = statSync(path, { throwIfNoEntry: false });
    if (!info) return "absent";
    if (info.isDirectory()) return `folder ${folderListing(path)}`;
    let content = "";
    try {
      content = createHash("sha256").update(readFileSync(path)).digest("hex");
    } catch {
      content = "unreadable";
    }
    return `${info.size}\u0000${info.mtimeMs}\u0000${content}`;
  };
  return sha(
    ...[...inputs.folders]
      .sort()
      .map((dir) =>
        existsSync(dir)
          ? `${dir}\u0000${folderListing(dir)}`
          : `${dir}\u0000absent`,
      ),
    ...[...inputs.files]
      .sort()
      .map((file) => `${file}\u0000${fileListing(file)}`),
  );
}

/** Metadata is accepted only together with the exact bytes it describes. */
interface CacheRecord {
  partial: string[];
  facts: CargoFacts;
  withheld?: Record<string, string>;
  target: string;
  cfgFlags?: string[];
  inputs?: ResolvedInputs;
  inputsFingerprint?: string;
  scipHash: string;
}

/**
 * A single captured pair, shared by indexing and report freshness checks.
 * Renames may interleave or a writer may die between them. A mismatched pair
 * (including legacy records without a digest) is a miss, never an answer.
 * Readers do not unlink misses: another writer may already have replaced them.
 */
async function readCacheFile(
  path: string,
  limit: number | undefined,
  retain: boolean,
  signal?: AbortSignal,
  onChunk?: (bytesRead: number) => void | Promise<void>,
): Promise<{ bytes: Buffer | undefined; hash: string }> {
  signal?.throwIfAborted();
  // Nonblocking open lets fstat reject non-files without waiting on a FIFO.
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    signal?.throwIfAborted();
    const info = await file.stat();
    signal?.throwIfAborted();
    if (!info.isFile() || (limit !== undefined && info.size > limit))
      throw Error("invalid cache size");
    const bytes = retain ? Buffer.allocUnsafe(info.size) : undefined;
    const chunk = Buffer.allocUnsafe(64 * 1024);
    const hash = createHash("sha256");
    let total = 0;
    for (;;) {
      signal?.throwIfAborted();
      // Read at most one byte beyond the opened file's recorded size, to
      // detect growth without allocating or hashing an unbounded stream.
      const { bytesRead } = await file.read(
        chunk,
        0,
        Math.min(chunk.length, info.size - total + 1),
        total,
      );
      signal?.throwIfAborted();
      if (!bytesRead) break;
      total += bytesRead;
      if ((limit !== undefined && total > limit) || total > info.size)
        throw Error("cache grew during read");
      const part = chunk.subarray(0, bytesRead);
      hash.update(part);
      bytes?.set(part, total - bytesRead);
      await onChunk?.(total);
      signal?.throwIfAborted();
    }
    const after = await file.stat();
    signal?.throwIfAborted();
    if (total !== info.size || after.size !== info.size)
      throw Error("cache size changed during read");
    return { bytes, hash: hash.digest("hex") };
  } finally {
    await file.close();
  }
}

async function readAnalyzerCache(
  stem: string,
  retain: boolean,
  signal?: AbortSignal,
  controls: RunControls = {},
): Promise<
  | { record: CacheRecord; scip: Buffer | undefined; identity: string }
  | undefined
> {
  try {
    // Preserve all metadata sizes the writer supports. The opened size still
    // bounds this read, and cancellation is checked between chunks.
    const metadata = await readCacheFile(
      `${stem}.json`,
      undefined,
      true,
      signal,
    );
    signal?.throwIfAborted();
    const record = JSON.parse(metadata.bytes!.toString("utf8")) as CacheRecord;
    if (!record.target || typeof record.scipHash !== "string") return undefined;
    const scip = await readCacheFile(
      `${stem}.scip`,
      SCIP_LIMIT,
      retain,
      signal,
      controls.cacheRead,
    );
    signal?.throwIfAborted();
    if (scip.hash !== record.scipHash) return undefined;
    return {
      record,
      scip: scip.bytes,
      identity: sha(metadata.hash, scip.hash),
    };
  } catch {
    signal?.throwIfAborted();
    return undefined;
  }
}

/**
 * The key a snapshot's index is reported under. Report queries verify the
 * exact bytes with bounded streaming memory; indexing retains its one read.
 */
export async function resolvedKey(
  workDir: string,
  key: string,
  controls: RunControls = {},
  signal?: AbortSignal,
  expectedCacheIdentity?: string,
): Promise<string | null> {
  try {
    const entry = await readAnalyzerCache(
      join(
        workDir,
        `scip-${key.slice(0, 32)}${controls.noDefaultFeatures ? "-nodefault" : ""}`,
      ),
      false,
      signal,
      controls,
    );
    if (
      expectedCacheIdentity !== undefined &&
      entry?.identity !== expectedCacheIdentity
    )
      return null;
    if (!entry) return key;
    return entry.record.inputs
      ? sha(key, inputsFingerprint(entry.record.inputs))
      : key;
  } catch {
    signal?.throwIfAborted();
    return expectedCacheIdentity === undefined ? key : null;
  }
}

/** The `rerun-if-changed` paths a build script printed in its `output`. */
function rerunIfChanged(output: string): string[] {
  return [...output.matchAll(/^cargo::?rerun-if-changed=(.+)$/gm)].map((m) =>
    m[1]!.trim(),
  );
}

function analyzerDocuments(
  scip: Uint8Array,
  facts: CargoFacts,
  manifest?: string,
): ScipDocument[] {
  const documents = readScip(scip);
  if (!manifest) return documents;
  const target = facts.selected;
  if (
    !target ||
    posix.join(posix.dirname(manifest), target.document) !== target.source
  )
    return [];
  const verified = selectedDocument(documents, target);
  return verified ? [verified] : [];
}

/** rust-analyzer's SCIP index of this snapshot, from the cache or a fresh run. */
export async function runAnalyzer(
  root: string,
  install: RustInstallation,
  sources: readonly { path: string; text: string; hash: string }[],
  contexts: readonly { path: string; text?: string | undefined }[],
  workDir: string,
  /** Key and cache state captured together by routeKey. */
  route: Awaited<ReturnType<typeof routeKey>>,
  signal?: AbortSignal,
  controls: RunControls = {},
  /** Report the verified cache inputs before a miss starts a fresh run. */
  noteKey?: (key: string) => void,
  /** With a previous key, this call can only load matching verified bytes. */
  expectedKey?: string,
): Promise<AnalyzerRun | Unavailable> {
  await mkdir(workDir, { recursive: true });
  const {
    key,
    crateCache,
    manifest,
    outside,
    macroConfigs,
    inputs: declared,
  } = route;
  const configChanged = {
    unavailable: "Cargo config changed during the selected Rust toolchain run",
  };
  const originalConfigs = () =>
    manifest &&
    directCargoConfigKey(root, manifest, workDir, install.cargoHome);
  const config = controls.noDefaultFeatures
    ? {
        ...ANALYZER_CONFIG,
        cargo: { ...ANALYZER_CONFIG.cargo, noDefaultFeatures: true },
      }
    : manifest
      ? {
          ...ANALYZER_CONFIG,
          cargo: { ...ANALYZER_CONFIG.cargo, target: install.host },
        }
      : ANALYZER_CONFIG;
  const stem = join(
    workDir,
    `scip-${key.slice(0, 32)}${controls.noDefaultFeatures ? "-nodefault" : ""}`,
  );
  const entry = await readAnalyzerCache(stem, true, signal, controls);
  if (!entry) noteKey?.(key);
  if (entry) {
    try {
      const { record, scip } = entry;
      // Sol review of 3d7fe37e, item 3: a source Cargo resolved outside the
      // checkout, or a build script's declared input, that changed since
      // makes the cached index stale: run again.
      const now = record.inputs ? inputsFingerprint(record.inputs) : undefined;
      const current = now === undefined ? key : sha(key, now);
      noteKey?.(current);
      signal?.throwIfAborted();
      if (
        record.target &&
        (expectedKey === undefined || current === expectedKey) &&
        (now === undefined || now === record.inputsFingerprint)
      ) {
        const documents = analyzerDocuments(scip!, record.facts, manifest);
        if (manifest && (!documents.length || record.target !== install.host))
          throw Error("cached SCIP has no verified selected Rust target");
        if (manifest && originalConfigs() !== outside) return configChanged;
        return {
          scip: scip!,
          documents,
          partial: record.partial,
          withheld: record.withheld ?? {},
          target: record.target,
          cfgFlags: record.cfgFlags ?? [],
          facts: record.facts,
          cached: true,
          cacheIdentity: entry.identity,
          key: current,
          elapsedMs: 0,
        };
      }
    } catch {
      signal?.throwIfAborted();
      // Corrupt entries are misses; never remove a competing writer's files.
    }
  }
  if (expectedKey !== undefined)
    return {
      unavailable:
        "Rust toolchain inputs changed or the cached index is no longer reusable",
    };
  const id = randomUUID();
  const run = join(
    manifest || macroConfigs ? await realpath(workDir) : workDir,
    `run-${id}`,
  );
  // Held for the whole run; the operating system releases it if this
  // process dies, so the next run's sweep can remove the folder.
  const lock = lockRun(`${run}.lock`);
  const project = join(run, "project");
  const cwd = manifest ? join(project, posix.dirname(manifest)) : project;
  const target = join(run, "target");
  const env = {
    ...install.base,
    CARGO_HOME: join(run, "cargo-home"),
    CARGO_TARGET_DIR: target,
    CARGO_NET_OFFLINE: "true",
  };
  const options = (timeoutMs: number) => ({
    cwd,
    timeoutMs,
    maxBytes: controls.outputLimit ?? OUTPUT_LIMIT,
    env,
    ...(signal ? { signal } : {}),
    ...(controls.clock ? { clock: controls.clock } : {}),
  });
  try {
    signal?.throwIfAborted();
    await mkdir(run, { recursive: true, mode: 0o700 });
    const runReal = await realpath(run);
    await copyProject(root, project, signal);
    if (
      manifest &&
      (!confinedFile(join(project, manifest)) ||
        hasAnalyzerProject(project, manifest))
    )
      return {
        unavailable:
          "the selected Rust manifest changed or has a rust-analyzer project override",
      };
    // The snapshot's Rust files and Cargo contexts (manifests, lockfile,
    // Cargo configuration), as the index captured them: an edit made on disk
    // after the capture never reaches the run (Sol review of 3d7fe37e,
    // item 4), so the index is cached only under the key of what it read.
    for (const file of [
      ...sources,
      ...contexts.filter(
        (c): c is { path: string; text: string } => typeof c.text === "string",
      ),
    ]) {
      const path = join(project, file.path);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, file.text);
    }
    // C-109: the verified Git link contents, in this copy only, verified
    // again after they are written.
    if (declared) {
      const problem = await applyRustInputs(project, declared, signal);
      if (problem) return problem;
    }
    if (
      manifest &&
      (existsSync(join(project, "Cargo.toml")) ||
        (await readFile(join(project, manifest), "utf8")) !==
          contexts.find((file) => file.path === manifest)?.text)
    )
      return {
        unavailable:
          "the selected Rust manifest no longer matches the captured checkout",
      };
    // Seventh review 8, and Sol review item 5: every relative path
    // dependency outside the checkout resolves from the copy as it does from
    // the checkout, transitively (`app -> ../dep -> ../child`): a link at
    // the place each would land points at the original folder. One that
    // would land outside the run's own folder cannot be placed.
    const queue: {
      placed: string;
      original: string;
      manifests: readonly { path: string; text?: string | undefined }[];
    }[] = manifest
      ? []
      : [{ placed: project, original: root, manifests: contexts }];
    const linked = new Set<string>();
    while (queue.length) {
      const { placed: from, original: origin, manifests } = queue.shift()!;
      for (const { base, value } of pathDependencies(manifests)) {
        if (isAbsolute(value)) continue;
        const clean = value.replace(/[*?[].*$/, "");
        const original = resolve(origin, base, clean);
        const fromRoot = relative(root, original);
        if (!fromRoot.startsWith("..") && !isAbsolute(fromRoot)) continue;
        const placed = resolve(from, base, clean);
        const inRun = relative(run, placed);
        if (!inRun || inRun.startsWith("..") || isAbsolute(inRun))
          return {
            unavailable: `the path dependency ${value} (in ${base || "."}/Cargo.toml) is outside the checkout further than the run's copy can reach`,
          };
        if (linked.has(placed)) continue;
        linked.add(placed);
        if (!existsSync(placed) && existsSync(original)) {
          await mkdir(dirname(placed), { recursive: true });
          await symlink(original, placed);
        }
        let text: string | undefined;
        try {
          text = await readFile(join(original, "Cargo.toml"), "utf8");
        } catch {
          text = undefined;
        }
        if (text !== undefined)
          queue.push({
            placed,
            original,
            manifests: [{ path: "Cargo.toml", text }],
          });
      }
    }
    await crateCacheOverlay(install.cargoHome, env.CARGO_HOME);
    if (manifest) {
      const staged = directCargoConfigKey(
        project,
        manifest,
        workDir,
        env.CARGO_HOME,
        { run },
      );
      if (typeof staged !== "string") return staged;
      if (staged !== outside) return configChanged;
    }
    const macroManifests = macroConfigs
      ? new Map(
          contexts
            .filter((file) => basename(file.path) === "Cargo.toml")
            .map((file) => [join(project, file.path), file.text]),
        )
      : new Map<string, string | undefined>();
    const proofInputsMatch = () => {
      if (!macroConfigs || !macroManifests.has(join(project, "Cargo.toml")))
        return false;
      const lock = join(project, "Cargo.lock");
      try {
        return (
          confinedFile(lock) &&
          readFileSync(lock, "utf8") ===
            contexts.find((file) => file.path === "Cargo.lock")?.text &&
          [...macroManifests].every(
            ([path, text]) =>
              confinedFile(path) && readFileSync(path, "utf8") === text,
          ) &&
          directCargoConfigKey(root, "Cargo.toml", workDir, install.cargoHome, {
            aliasOnly: true,
          }) === macroConfigs &&
          directCargoConfigKey(project, "Cargo.toml", workDir, env.CARGO_HOME, {
            run,
            aliasOnly: true,
          }) === macroConfigs
        );
      } catch {
        return false;
      }
    };
    const macroInputsCaptured = proofInputsMatch();
    await mkdir(target, { recursive: true });
    signal?.throwIfAborted();
    // Sol review of 3d7fe37e, item 6: Cargo's own reading of its
    // configuration, in the run's copy (it reads what the run reads). The
    // `config get` command is unstable; RUSTC_BOOTSTRAP lets this one call
    // use it, and it writes nothing.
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
      { ...options(10 * 60_000), env: { ...env, RUSTC_BOOTSTRAP: "1" } },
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
          : [String(configured)];
    if (targets.length > 1)
      return {
        unavailable: `the Cargo configuration names more than one build target (${targets.join(", ")}); the route uses one configuration`,
      };
    if (targets[0]?.endsWith(".json"))
      return {
        unavailable: `the Cargo configuration names a target file (${targets[0]}); the route supports named targets only`,
      };
    const buildFor = targets[0] ?? install.host;
    if (manifest && (buildFor !== install.host || controls.noDefaultFeatures))
      return {
        unavailable:
          "a selected Rust manifest requires the host target and default features",
      };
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
      ],
      options(10 * 60_000),
    );
    cancelled(meta);
    let facts: CargoFacts = {
      procMacroPackages: [],
      procMacroTargets: [],
      libraryRoots: [],
    };
    const capturedSources = manifest
      ? new Map(sources.map((file) => [file.path, file.text]))
      : undefined;
    let units: ExpectedUnits | undefined;
    let macroMetadata: Metadata | undefined;
    let cfgFlags: string[] = [];
    const resolvedFolders = new Set<string>();
    const packageDirs = new Map<string, string[]>();
    if (meta.kind === "exited" && meta.code === 0)
      try {
        const metadata = JSON.parse(meta.stdout) as Metadata;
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
        const tree = await runProcess(
          install.cargo,
          [
            "tree",
            "--workspace",
            "--offline",
            "--target",
            buildFor,
            "-e",
            "normal,build,dev",
            ...(controls.noDefaultFeatures ? ["--no-default-features"] : []),
            "--prefix",
            "none",
            "--format",
            "{p}",
            "--charset",
            "ascii",
          ],
          options(10 * 60_000),
        );
        cancelled(tree);
        units = expectedUnits(
          metadata,
          tree.kind === "exited" && tree.code === 0
            ? treePackages(tree.stdout)
            : undefined,
        );
        if (!units) partial.push("cargo metadata gave no resolved graph");
        if (
          macroInputsCaptured &&
          !manifest &&
          !controls.noDefaultFeatures &&
          !targets.length &&
          tree.kind === "exited" &&
          tree.code === 0 &&
          metadata.packages.every(
            (pkg) =>
              pkg.source !== null ||
              macroManifests.has(pkg.manifest_path ?? ""),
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
              ...(controls.noDefaultFeatures ? ["--no-default-features"] : []),
            ],
            {
              ...options(10 * 60_000),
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
            : `${firstLine(result)}`;
        };
        const effective = await printCfg({});
        const plain = await printCfg({ CARGO_ENCODED_RUSTFLAGS: "" });
        if (typeof effective === "string" || typeof plain === "string")
          partial.push(
            `the effective cfg could not be read (cargo rustc --print cfg): ${typeof effective === "string" ? effective : plain}`,
          );
        else cfgFlags = [...effective].filter((x) => !plain.has(x)).sort();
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
        `cargo metadata failed offline (dependencies not in the crate cache?): ${firstLine(meta)}`,
      );
    if (manifest && capturedSources) {
      if (partial.length || !facts.selected)
        return {
          unavailable:
            partial[0] ??
            "the selected Rust configuration could not be verified",
        };
      const check = await runProcess(
        install.cargo,
        ["check", "--offline", "--all-targets", "--target", buildFor],
        options(10 * 60_000),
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
    }
    await writeFile(join(run, "analyzer.json"), JSON.stringify(config));
    const output = join(run, "index.scip");
    const started = performance.now();
    const result = await runProcess(
      install.analyzer,
      [
        "scip",
        ".",
        "--output",
        output,
        "--config-path",
        join(run, "analyzer.json"),
      ],
      options(controls.limitMs ?? RUN_LIMIT_MS),
    );
    cancelled(result);
    if (result.kind !== "exited" || result.code !== 0)
      return {
        unavailable: `rust-analyzer ${result.kind === "exited" ? `exited ${result.code}` : result.kind}: ${result.stderr.trim().split("\n").slice(-3).join(" ")}`,
      };
    let size = 0;
    try {
      size = (await stat(output)).size;
    } catch {
      return { unavailable: "rust-analyzer wrote no index" };
    }
    if (size > SCIP_LIMIT)
      return { unavailable: `the index is larger than ${SCIP_LIMIT} bytes` };
    const captured = await readCacheFile(output, SCIP_LIMIT, true, signal);
    const scip = captured.bytes!;
    const missing = units && (await unfinished(target, units));
    if (missing)
      partial.push(
        ...missing.scripts,
        ...missing.macros.map((name) => `proc macro ${name} was not built`),
      );
    // Proc macros that failed to expand, per file. The same target folder,
    // so build scripts and proc macros are not built again.
    const diagnostics = await runProcess(
      install.analyzer,
      ["diagnostics", "."],
      options(controls.limitMs ?? RUN_LIMIT_MS),
    );
    cancelled(diagnostics);
    const failures = procMacroFailures(diagnostics.stdout, cwd);
    // The analyzer emits the marker at the end for both ordinary exits:
    // 0 for a clean scan, 1 for a scan that reported source errors.
    if (
      !failures.complete ||
      diagnostics.kind !== "exited" ||
      diagnostics.signal !== null ||
      (diagnostics.code !== 0 && diagnostics.code !== 1)
    ) {
      const outcome =
        diagnostics.kind !== "exited"
          ? diagnostics.kind
          : diagnostics.signal
            ? `signal ${diagnostics.signal}`
            : `exited ${diagnostics.code}`;
      partial.push(
        `rust-analyzer diagnostics did not finish (${outcome}), so proc-macro failures are unknown`,
      );
    }
    const withheld = Object.fromEntries([...failures.files].sort());
    // An item a failed macro would have generated can be called from any
    // file, and rust-analyzer may then name another item of that name: no
    // answer is applied anywhere (the files are listed in the report).
    if (failures.files.size)
      partial.push(
        `a proc macro failed to expand in ${failures.files.size} file${failures.files.size === 1 ? "" : "s"}: ${Object.entries(
          withheld,
        )
          .slice(0, 3)
          .map(([file, why]) => `${file}: ${why}`)
          .join("; ")}`,
      );
    const elapsedMs = performance.now() - started;
    // Sixth review D: decoded before anything is cached; an index that
    // cannot be read is reported and never kept.
    let documents: ScipDocument[];
    try {
      documents = analyzerDocuments(scip, facts, manifest);
    } catch (error) {
      return {
        unavailable: `rust-analyzer's index cannot be read: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    // Seventh review: validated completely before anything is cached. A
    // library root the index does not hold makes it partial, so it is
    // never kept, and an explicit index never reuses it.
    const indexedPaths = new Set(documents.map((doc) => doc.path));
    if (manifest && !documents.length)
      partial.push(
        "SCIP has no unique verified document for the selected Rust binary root",
      );
    for (const path of facts.libraryRoots)
      if (!indexedPaths.has(path))
        partial.push(`crate root ${path} is not in the index`);
    if (
      missing?.macros.length &&
      partial.length === missing.macros.length &&
      macroMetadata &&
      !facts.ambiguousCrates?.length &&
      !resolvedFolders.size &&
      !cfgFlags.length
    ) {
      if (
        proofInputsMatch() &&
        (await metadataOnlyMacros(
          macroMetadata,
          missing.macros,
          project,
          new Map(sources.map((file) => [join(project, file.path), file.text])),
          join(run, "macro-check"),
          install.cargo,
          options(controls.limitMs ?? RUN_LIMIT_MS),
        )) &&
        proofInputsMatch()
      )
        partial.length = 0;
    }
    // Kept only when complete: a partial index or a failed proc macro may
    // come from the environment (a missing system library), which the key
    // does not see, so it is run again next time.
    // Item 3: every `rerun-if-changed` input a build script declared,
    // outside the checkout and the run (inside them the key sees it).
    const resolvedFiles = new Set<string>();
    const rootReal = await realpath(root).catch(() => root);
    for (const { name, output } of (await cargoArtifacts(target)).outputs) {
      let text: string;
      try {
        text = await readFile(output, "utf8");
      } catch {
        continue;
      }
      for (const declared of rerunIfChanged(text)) {
        const bases = isAbsolute(declared)
          ? [""]
          : (packageDirs.get(name) ?? []);
        for (const base of bases) {
          const path = await realpath(resolve(base, declared)).catch(() =>
            resolve(base, declared),
          );
          const inside = (b: string) => {
            const r = relative(b, path);
            return !r.startsWith("..") && !isAbsolute(r);
          };
          if (inside(run) || inside(runReal) || inside(rootReal)) continue;
          resolvedFiles.add(path);
        }
      }
    }
    const inputs: ResolvedInputs = {
      folders: [...resolvedFolders].sort(),
      files: [...resolvedFiles].sort(),
    };
    const lockText = contexts.find(
      (file) => file.path === lockPath(manifest),
    )?.text;
    if (
      (await crateCacheState(install.cargoHome, lockText, signal)) !==
      crateCache
    )
      return {
        unavailable: "the Cargo cache changed during the Rust toolchain run",
      };
    if (
      manifest &&
      (originalConfigs() !== outside ||
        directCargoConfigKey(project, manifest, workDir, env.CARGO_HOME, {
          run,
        }) !== outside)
    )
      return configChanged;
    if (declared && !(await nativeUnchanged(root, declared, signal)))
      return {
        unavailable:
          "the declared native inputs changed during the Rust toolchain run",
      };
    const fingerprint = inputsFingerprint(inputs);
    let cacheIdentity: string | undefined;
    if (!partial.length && !failures.files.size) {
      const tmp = randomUUID();
      const metadata = JSON.stringify({
        partial,
        facts,
        withheld,
        target: buildFor,
        cfgFlags,
        inputs,
        inputsFingerprint: fingerprint,
        scipHash: captured.hash,
      });
      await writeFile(`${stem}.${tmp}.partial`, scip);
      await rename(`${stem}.${tmp}.partial`, `${stem}.scip`);
      await writeFile(`${stem}.json.${tmp}.partial`, metadata);
      await rename(`${stem}.json.${tmp}.partial`, `${stem}.json`);
      const metadataHash = createHash("sha256").update(metadata).digest("hex");
      cacheIdentity = sha(metadataHash, captured.hash);
      await prune(workDir, stem);
    }
    return {
      scip,
      documents,
      partial,
      withheld,
      target: buildFor,
      cfgFlags,
      facts,
      cached: false,
      ...(cacheIdentity ? { cacheIdentity } : {}),
      key: sha(key, fingerprint),
      elapsedMs,
    };
  } finally {
    // Never masks the run's own outcome: a folder that cannot be removed is
    // left for the next sweep.
    await removeRun(run);
    lock?.close();
    await rm(`${run}.lock`, { force: true }).catch(() => {});
  }
}

/** Keeps the newest KEEP cached indexes. */
async function prune(workDir: string, keep: string): Promise<void> {
  const entries: { stem: string; time: number }[] = [];
  for (const name of await readdir(workDir)) {
    if (!/^scip-[0-9a-f]{32}\.json$/.test(name)) continue;
    const stem = join(workDir, name.slice(0, -5));
    try {
      entries.push({ stem, time: (await stat(join(workDir, name))).mtimeMs });
    } catch {
      /* gone */
    }
  }
  entries.sort((a, b) => b.time - a.time);
  for (const entry of entries.slice(KEEP)) {
    if (entry.stem === keep) continue;
    await rm(`${entry.stem}.json`, { force: true });
    await rm(`${entry.stem}.scip`, { force: true });
  }
}
