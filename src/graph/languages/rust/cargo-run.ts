// SPDX-License-Identifier: MIT
// Cargo asked about the project's dependencies on a copy of its manifests
// in a temporary directory, so the checkout is never written and no file in
// it (a `.cargo/config.toml`, a `rust-toolchain.toml`) steers the call. The
// copy holds every Cargo.toml, the lockfile when there is one, and an empty
// file for each target a manifest names (Cargo wants a target per package;
// their contents do not change what resolves). A target Cargo would infer
// (src/lib.rs, src/main.rs, a named target's default path) is copied only
// where the checkout has that file, so Cargo infers on the copy what it
// infers in the project.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { toolOnPath } from "../../../project/local-trust.js";
import { string } from "./cargo-manifest.js";
import { readToml, table } from "./toml.js";

/** A cargo outside the checkout and the environment it runs with. */
export type HostCargo = {
  path: string;
  env: Readonly<Record<string, string | undefined>>;
  /** The checkout, whose inferred target files the copy mirrors. */
  checkout?: string;
};
/** Every captured Cargo.toml: path and text (null when unreadable). */
export type Manifests = readonly (readonly [string, string | null])[];
type Outcome = { ok: true } | { ok: false; error: string };

/** The user's cargo on PATH, unless it resolves inside the checkout. */
export async function hostCargo(root: string): Promise<HostCargo | undefined> {
  const path = await toolOnPath("cargo", root);
  return path === undefined
    ? undefined
    : { path, env: process.env, checkout: root };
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
  manifests: Manifests,
  home: string,
  cargo: HostCargo,
  signal?: AbortSignal,
): Promise<Written | null> {
  return await inCopy(
    root,
    manifests,
    undefined,
    cargo,
    async (dir, manifest) => {
      const run = await runCargo(
        cargo,
        ["generate-lockfile", "--offline", "--manifest-path", manifest],
        dir,
        { CARGO_HOME: home, CARGO_NET_OFFLINE: "true" },
        signal,
      );
      return run.ok ? await written(dir, manifest) : null;
    },
  ).catch(() => null);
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
  manifests: Manifests,
  lock: string | undefined,
  home: string,
  cargo: HostCargo,
  signal?: AbortSignal,
  update = false,
): Promise<Written | { error: string }> {
  try {
    return await inCopy(root, manifests, lock, cargo, async (dir, manifest) => {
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

/** Runs `use` on a fresh copy, which is removed afterwards. */
async function inCopy<T>(
  root: string,
  manifests: Manifests,
  lock: string | undefined,
  cargo: HostCargo,
  use: (dir: string, manifest: string) => Promise<T>,
): Promise<T> {
  if (manifests.some(([, text]) => text === null))
    throw Error("a Cargo.toml could not be read");
  const dir = await mkdtemp(join(tmpdir(), "pymtheg-cargo-"));
  try {
    for (const [path, text] of manifests) {
      await mkdir(join(dir, posix.dirname(path)), { recursive: true });
      await writeFile(join(dir, path), text!);
      const inCheckout = cargo.checkout;
      const exists = inCheckout
        ? (target: string) =>
            existsSync(join(inCheckout, posix.dirname(path), target))
        : undefined;
      for (const target of targets(text!, exists)) {
        const at = join(dir, posix.dirname(path), target);
        if (!at.startsWith(dir)) continue;
        await mkdir(join(at, ".."), { recursive: true });
        await writeFile(at, "", { flag: "a" });
      }
    }
    const manifest = join(dir, root);
    if (lock !== undefined) await writeFile(lockBeside(manifest), lock);
    return await use(dir, manifest);
  } finally {
    await rm(dir, { recursive: true, force: true });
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
 * (src/lib.rs stands in when none is), and an explicit path always.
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
  const build = pkg.build;
  if (typeof build === "string") explicit.push(build);
  else if (build === true) explicit.push("build.rs");
  const kept = exists ? inferred.filter(exists) : inferred;
  return [
    ...(kept.length || explicit.length ? kept : ["src/lib.rs"]),
    ...explicit,
  ];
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
      args,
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
  const text = (start < 0 ? lines.slice(-2) : lines.slice(start, start + 4))
    .join(" ")
    .slice(0, 400);
  return text || error.message;
}
