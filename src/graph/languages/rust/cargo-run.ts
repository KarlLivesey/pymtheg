// SPDX-License-Identifier: MIT
// Cargo asked about the project's dependencies on a copy of its manifests
// in a temporary directory, so the checkout is never written and no file in
// it (a `.cargo/config.toml`, a `rust-toolchain.toml`) steers the call. The
// copy holds every Cargo.toml, the lockfile when there is one, and an empty
// file for each target a manifest names (Cargo wants a target per package;
// their contents do not change what resolves). A target Cargo would infer
// (src/lib.rs, src/main.rs, a named target's default path) is copied only
// where the checkout has that file, so Cargo infers on the copy what it
// infers in the project. One copy serves many calls, one at a time: each
// call's lockfiles are removed when it ends.
import { execFile } from "node:child_process";
import {
  existsSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, posix } from "node:path";
import {
  type Checkout,
  insideCheckout,
  outsideTool,
  pathFolders,
  refusedTool,
  toolInsideCheckout,
  userEnvironment,
} from "../../../project/repository-programs.js";
import { toolMessage } from "../../tool-message.js";
import { string } from "./cargo-manifest.js";
import {
  refusedToolchain,
  rustupHome,
  rustupSettings,
} from "./rustup-choice.js";
import { readToml, table } from "./toml.js";

/** A cargo outside the checkout and the environment it runs with. */
export type HostCargo = {
  path: string;
  env: Readonly<Record<string, string | undefined>>;
  /** Cargo options before every call's own (`--config ...`). */
  args?: readonly string[];
  /** Why Cargo cannot fetch here (it has no rustc); a lock still derives. */
  noFetch?: string;
  /** The checkout, whose inferred target files the copy mirrors. */
  checkout?: string;
};
/** Why the cargo there is is not started: it is the repository's. */
export type RefusedCargo = { refused: string };
/** Every captured Cargo.toml: path and text (null when unreadable). */
export type Manifests = readonly (readonly [string, string | null])[];
type Outcome = { ok: true } | { ok: false; error: string };
/** A copy of the manifests, written when first used. */
export type ManifestCopy = {
  manifests: Manifests;
  /** The checkout the manifests come from, when known. */
  checkout?: string;
  dir?: string;
};

/** A copy of `manifests` for Cargo calls made one at a time. */
export const manifestCopy = (
  manifests: Manifests,
  checkout?: string,
): ManifestCopy => ({
  manifests,
  ...(checkout === undefined ? {} : { checkout }),
});

/** Removes the copy, if it was written. */
export async function removeManifestCopy(copy: ManifestCopy): Promise<void> {
  if (copy.dir) await rm(copy.dir, { recursive: true, force: true });
  delete copy.dir;
}

/**
 * The rustc of a call without one: a path under the Node executable, a
 * file, so it can never exist or run. Cargo resolves a lock without the
 * rustc it asks for its version; a fetch needs one and is not made.
 */
const NO_RUSTC = join(process.execPath, "rustc");
const exe = (name: string) =>
  process.platform === "win32" ? `${name}.exe` : name;

/**
 * The rustup a tool is a proxy of: the rustup executable itself (by real
 * path, or the same file as a `rustup` beside it, as a hard link is).
 */
export function rustupBehind(tool: string): string | undefined {
  try {
    const real = realpathSync(tool);
    if (basename(real) === exe("rustup")) return real;
    const beside = join(dirname(tool), exe("rustup"));
    const own = statSync(tool);
    const rustup = statSync(beside);
    return own.dev === rustup.dev && own.ino === rustup.ino
      ? beside
      : undefined;
  } catch {
    return undefined;
  }
}
const rustupProxy = (tool: string) => rustupBehind(tool) !== undefined;

/**
 * The folder of the user's own rustup toolchain, read from rustup's files
 * without running it: `RUSTUP_TOOLCHAIN` from the user's environment, else
 * `default_toolchain` in RUSTUP_HOME's settings.toml (its per-folder
 * overrides are never read). The name matches one toolchain folder exactly
 * or as the only one with a target triple after it; otherwise none.
 */
function userToolchain(
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const home = rustupHome(env);
  try {
    const name =
      env.RUSTUP_TOOLCHAIN || string(rustupSettings(env)?.default_toolchain);
    if (!name || /[/\\]/.test(name)) return undefined;
    const folders = readdirSync(join(home, "toolchains"));
    const found = folders.includes(name)
      ? [name]
      : folders.filter((folder) => folder.startsWith(`${name}-`));
    return found.length === 1 ? join(home, "toolchains", found[0]!) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A toolchain program on the user's PATH outside the checkout (by real
 * path), as the toolchain's own binary: a rustup proxy stands for the
 * user's toolchain's program of that name, which must lie outside the
 * checkout too. No path when there is none or the toolchain is unclear, with
 * the reason when it is the repository's.
 */
function toolchainBinary(
  name: string,
  checkout: Checkout,
  env: Readonly<Record<string, string | undefined>>,
): { path: string } | { refused?: string } {
  const found = outsideTool(name, pathFolders(env), checkout);
  if (!("path" in found) || !rustupProxy(found.path)) return found;
  const toolchain = userToolchain(env);
  const real = toolchain && join(toolchain, "bin", exe(name));
  if (!real) return {};
  try {
    if (!statSync(real).isFile() || rustupProxy(real)) return {};
  } catch {
    return {};
  }
  return toolInsideCheckout(real, checkout.root)
    ? { refused: refusedTool(name, real) }
    : { path: real };
}

/** Cargo's environment settings that choose a compiler, a wrapper or a credential provider. */
const CARGO_HOOKS =
  /^CARGO_BUILD_RUSTC|^CARGO_REGISTRY_(?:GLOBAL_)?CREDENTIAL_PROVIDERS?$|^CARGO_REGISTRIES_.+_CREDENTIAL_PROVIDER$/;

/**
 * The user's cargo and the environment its calls run with. Nothing of the
 * repository's chooses a program:
 * - cargo and rustc are the toolchain's own binaries outside the checkout
 *   (by real path), never rustup proxies (which would read a toolchain
 *   file); rustup installs nothing;
 * - Cargo runs in a copy under the temporary folder (inCopy), which holds
 *   no `.cargo/config` and has no folder of the checkout above it;
 * - no compiler wrapper runs, nor a credential provider without trust;
 * - without such a rustc, Cargo is given none: it still resolves a lock
 *   offline, and no fetch is made (`noFetch`).
 */
export function hostCargo(
  project: Checkout,
): HostCargo | RefusedCargo | undefined {
  const { root, trusted } = project;
  // Its calls run in a copy under the temporary folder (inCopy).
  const refused = refusedToolchain(root, tmpdir(), process.env);
  if (refused) return { refused };
  const cargo = toolchainBinary("cargo", project, process.env);
  if (!("path" in cargo))
    return cargo.refused === undefined ? undefined : { refused: cargo.refused };
  const rustc = toolchainBinary("rustc", project, process.env);
  const rustcPath = "path" in rustc ? rustc.path : undefined;
  const env = userEnvironment(project, [
    cargo.path,
    ...(rustcPath ? [rustcPath] : []),
  ]);
  for (const name of Object.keys(env))
    if (CARGO_HOOKS.test(name)) delete env[name];
  env.RUSTC = rustcPath ?? NO_RUSTC;
  // Empty disables a wrapper from any Cargo configuration too.
  env.RUSTC_WRAPPER = "";
  env.RUSTC_WORKSPACE_WRAPPER = "";
  env.RUSTUP_AUTO_INSTALL = "0";
  // Build output would land in the copy: no call here builds (see runCargo).
  delete env.CARGO_TARGET_DIR;
  return {
    path: cargo.path,
    env,
    checkout: root,
    ...(trusted
      ? {}
      : { args: ["--config", "registry.global-credential-providers=[]"] }),
    ...("path" in rustc
      ? {}
      : {
          noFetch:
            rustc.refused ??
            "no rustc of the user's toolchain outside the checkout, which Cargo needs to fetch",
        }),
  };
}

/**
 * What Cargo wrote: the lock beside the manifest, or `member` when it wrote
 * one further up, because Cargo counts the manifest's package as a member
 * of an enclosing workspace (whose lock is that workspace's).
 */
export type Written = { lock: string } | { member: true };

/**
 * Cargo's resolver offline (`generate-lockfile --offline`): the lock it
 * makes for the root from the local cache alone, or null.
 */
export async function offlineLock(
  root: string,
  copy: ManifestCopy,
  home: string,
  cargo: HostCargo,
  signal?: AbortSignal,
): Promise<Written | null> {
  return await inCopy(root, copy, undefined, async (dir, manifest) => {
    const run = await runCargo(
      cargo,
      ["generate-lockfile", "--offline", "--manifest-path", manifest],
      dir,
      { CARGO_HOME: home, CARGO_NET_OFFLINE: "true" },
      signal,
    );
    return run.ok ? await written(dir, manifest) : null;
  }).catch(() => null);
}

/**
 * `cargo fetch` for the root: with `--locked` and the project's lock when
 * it has one, else unlocked, when Cargo also writes the lock it resolved
 * (returned). `update` fetches from the project's lock without `--locked`,
 * so Cargo first brings a lock that no longer matches its manifests up to
 * date, as it would before a build (on the copy; the lock it writes is
 * returned). Cargo's own offline setting applies.
 */
export async function fetchDependencies(
  root: string,
  copy: ManifestCopy,
  lock: string | undefined,
  home: string,
  cargo: HostCargo,
  signal?: AbortSignal,
  update = false,
): Promise<Written | { error: string }> {
  if (cargo.noFetch) return { error: cargo.noFetch };
  try {
    return await inCopy(root, copy, lock, async (dir, manifest) => {
      const run = await runCargo(
        cargo,
        [
          "fetch",
          ...(lock === undefined || update ? [] : ["--locked"]),
          "--manifest-path",
          manifest,
        ],
        dir,
        { CARGO_HOME: home },
        signal,
      );
      return run.ok ? await written(dir, manifest) : { error: run.error };
    });
  } catch (error) {
    signal?.throwIfAborted();
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const lockBeside = (manifest: string) => join(manifest, "..", "Cargo.lock");

async function written(dir: string, manifest: string): Promise<Written> {
  try {
    return { lock: await readFile(lockBeside(manifest), "utf8") };
  } catch (error) {
    // Cargo writes the lock at its workspace root, an enclosing directory.
    for (
      let at = join(manifest, "..", "..");
      at.startsWith(dir);
      at = join(at, "..")
    )
      if (existsSync(join(at, "Cargo.lock"))) return { member: true };
    throw error;
  }
}

/**
 * Runs `use` on the copy, holding `lock` beside the root's manifest. The
 * copy is as fresh afterwards: Cargo writes lockfiles only at workspace
 * roots, which hold a manifest, and those are removed.
 */
async function inCopy<T>(
  root: string,
  copy: ManifestCopy,
  lock: string | undefined,
  use: (dir: string, manifest: string) => Promise<T>,
): Promise<T> {
  const { manifests } = copy;
  if (manifests.some(([, text]) => text === null))
    throw Error("a Cargo.toml could not be read");
  const dir = (copy.dir ??= await writeCopy(manifests, copy.checkout));
  try {
    const manifest = join(dir, root);
    if (lock !== undefined) await writeFile(lockBeside(manifest), lock);
    return await use(dir, manifest);
  } finally {
    for (const [path] of manifests)
      rmSync(lockBeside(join(dir, path)), { force: true });
  }
}

/** Writes every manifest and an empty file for each target it names. */
async function writeCopy(
  manifests: Manifests,
  checkout?: string,
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pymtheg-cargo-"));
  try {
    // Cargo reads configuration from every folder above the copy: none of
    // them may be the checkout's (a temporary folder set inside it).
    if (checkout !== undefined && insideCheckout(dir, checkout))
      throw Error("the temporary folder is inside the checkout");
    for (const [path, text] of manifests) {
      await mkdir(join(dir, posix.dirname(path)), { recursive: true });
      await writeFile(join(dir, path), text!);
      const exists =
        checkout === undefined
          ? undefined
          : (target: string) =>
              existsSync(join(checkout, posix.dirname(path), target));
      for (const target of targets(text!, exists)) {
        const at = join(dir, posix.dirname(path), target);
        if (!at.startsWith(dir)) continue;
        await mkdir(join(at, ".."), { recursive: true });
        await writeFile(at, "", { flag: "a" });
      }
    }
    return dir;
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Where Cargo looks for a target named without a path, by kind. */
const DEFAULT_DIRECTORY: Record<string, string> = {
  bin: "src/bin",
  example: "examples",
  test: "tests",
  bench: "benches",
};

/**
 * The target files a package manifest can name, with Cargo's default paths.
 * Given `exists`, an inferred path is kept only where the checkout has it
 * (src/lib.rs stands in when none is); explicit paths and the build script
 * always.
 */
function targets(text: string, exists?: (path: string) => boolean): string[] {
  const value = readToml(text);
  const pkg = table(value?.package);
  if (!pkg) return [];
  const explicit: string[] = [];
  const inferred = ["src/lib.rs", "src/main.rs"];
  for (const key of ["lib", "bin", "example", "test", "bench"]) {
    const entry = value?.[key];
    for (const t of Array.isArray(entry) ? entry : [entry]) {
      const path = string(table(t)?.path);
      const name = string(table(t)?.name);
      if (path) explicit.push(path);
      else if (name && DEFAULT_DIRECTORY[key] && !/[/\\]|^\.\.?$/.test(name))
        inferred.push(`${DEFAULT_DIRECTORY[key]}/${name}.rs`);
    }
  }
  const kept = exists ? inferred.filter(exists) : inferred;
  const found = [
    ...(kept.length || explicit.length ? kept : ["src/lib.rs"]),
    ...explicit,
  ];
  // Without `build`, Cargo takes a build.rs beside the manifest; a package
  // that `links` a native library must have one, so one is always given.
  const build = pkg.build;
  if (typeof build === "string") found.push(build);
  else if (build !== false) found.push("build.rs");
  return found;
}

/** One cargo call; a failure carries Cargo's own error lines. */
function runCargo(
  cargo: HostCargo,
  args: string[],
  dir: string,
  env: Record<string, string>,
  signal?: AbortSignal,
): Promise<Outcome> {
  return new Promise((resolve) =>
    execFile(
      cargo.path,
      [...(cargo.args ?? []), ...args],
      {
        cwd: dir,
        env: { ...cargo.env, ...env },
        maxBuffer: 16 * 1024 * 1024,
        ...(signal ? { signal } : {}),
      },
      (error, _stdout, stderr) =>
        resolve(
          error
            ? { ok: false, error: cargoError(String(stderr), dir, error) }
            : // Resolving and fetching build nothing: build output (a build
              // script's, a proc macro's) in the copy fails the call.
              existsSync(join(dir, "target"))
              ? { ok: false, error: "Cargo built in the manifest copy" }
              : { ok: true },
        ),
    ),
  );
}

/** Cargo's `error:` lines and their causes, the copy's path left out. */
function cargoError(stderr: string, dir: string, error: Error): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll(dir, "."))
    .filter(Boolean);
  const start = lines.findIndex((line) => line.startsWith("error"));
  const said = start < 0 ? lines.slice(-2) : lines.slice(start, start + 4);
  return toolMessage(said.join(" ") || error.message, undefined, 400);
}
