// SPDX-License-Identifier: MIT
// The Pymtheg build a sweep measures: an installed release or a local build
// identified by its graph build digest.

import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { compare, environment, exists, measured, version } from "./run-env.mjs";

export async function installRelease(scratch) {
  const prefix = join(scratch, "release");
  const release = join(prefix, "node_modules/pymtheg");
  const entry = join(release, "dist/cli/main.js");
  if (!await exists(entry) || !await exists(join(prefix, "package-lock.json"))) {
    await rm(prefix, { recursive: true, force: true });
    await mkdir(prefix, { recursive: true });
    const result = await measured({ command: "npm", args: [
      "install", "--prefix", prefix, "--cache", join(scratch, "npm-cache"), "--userconfig", "/dev/null",
      "--globalconfig", join(scratch, "empty-npmrc"), "--registry", "https://registry.npmjs.org/",
      "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", "--save-exact", `pymtheg@${version}`,
    ], cwd: prefix, log: join(scratch, "npm-install"), seconds: 600,
    env: { ...environment, NO_UPDATE_NOTIFIER: "1" } });
    if (result.code !== 0) throw Error("Release install failed; see npm-install.err under scratch");
  }
  const lock = JSON.parse(await readFile(join(prefix, "package-lock.json"), "utf8"));
  const { version: locked, resolved, integrity } = lock.packages["node_modules/pymtheg"];
  const installed = JSON.parse(await readFile(join(release, "package.json"), "utf8"));
  if (locked !== version || installed.version !== version || !integrity ||
      resolved !== `https://registry.npmjs.org/pymtheg/-/pymtheg-${version}.tgz`) {
    throw Error("Scratch package does not match the public npm release");
  }
  return { entry, provenance: { package: `pymtheg@${version}`, resolved, integrity, node: process.version } };
}

/**
 * What a directory build's digest covers: the package files a graph run reads
 * (`package.json` `files`) and, in a checkout, the lockfile that pins its
 * node_modules. An unpacked package directory has no lockfile and is not
 * required to. The Go helper and standard-library table sit outside dist/
 * and are read on first Go use, so a build without them used to pass the
 * same digest and fail later. Studio assets, docs and examples are not graph
 * inputs. Digests without `digestScheme` in their provenance covered only
 * package.json, the lockfile, dist and grammars; they do not show the Go
 * files were present (C-117).
 */
export const graphBuildDigestScheme = "graph-runtime-v5";
const goRuntimeFiles = ["src/graph/languages/go/toolchain/golinks.go", "src/graph/languages/go/stdlib/table.txt.gz"];
// The Rust standard library table, read on first Rust use, and the standard
// macro argument shapes parsing reads.
const rustRuntimeFiles = ["src/graph/languages/rust/std/table.txt.gz", "src/graph/languages/rust/std/macros.txt"];
export const graphBuildInputs = ["package.json", "package-lock.json", "dist", "grammars", "readers", ...goRuntimeFiles, ...rustRuntimeFiles];
export const requiredGraphBuildFiles = ["package.json", "dist/cli/main.js",
  "grammars/go/tree-sitter-go.wasm", "grammars/rust/tree-sitter-rust.wasm", "readers/go/go-reader.wasm", ...goRuntimeFiles, ...rustRuntimeFiles];

/**
 * The real path of `name` under the real build `root`, or undefined when it
 * does not exist. Links may point anywhere inside the build, never outside
 * it, so the digest names only bytes that belong to the build.
 */
async function confinedPath(root, name) {
  let real;
  try {
    real = await realpath(join(root, name));
  } catch (error) {
    if (["ENOENT", "ENOTDIR"].includes(error.code)) return undefined;
    throw error;
  }
  if (real !== root && !real.startsWith(`${root}/`)) throw Error(`Build path ${name} links outside the build directory`);
  return real;
}

async function requireStableDistPaths(root) {
  // Node uses a compiled module's real location for import.meta.url and
  // relative imports. Keep that location anchored to the hashed layout.
  const dist = join(root, "dist");
  if ((await lstat(dist)).isSymbolicLink()) throw Error("Compiled build path dist must not be a symbolic link");
  for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
    if (entry.isSymbolicLink()) {
      const name = relative(root, join(entry.parentPath, entry.name));
      throw Error(`Compiled build path ${name} must not be a symbolic link`);
    }
  }
}

async function requireGraphInputs(root, kind) {
  const missing = [];
  for (const name of requiredGraphBuildFiles) {
    const real = await confinedPath(root, name);
    if (!real || !(await stat(real)).isFile()) missing.push(name);
  }
  if (missing.length) {
    throw Error(`${kind} lacks graph runtime inputs: ${missing.join(", ")}. ` +
      "Use a checkout after npm run build:core, an installed package or a packed .tgz");
  }
  await requireStableDistPaths(root);
}

export async function buildDigest(path) {
  const root = await realpath(path);
  await requireGraphInputs(root, "Build directory");
  const hash = createHash("sha256").update(`${graphBuildDigestScheme}\0`);
  async function capture(name, ancestors = new Set()) {
    const real = await confinedPath(root, name);
    if (!real) throw Error(`Build path ${name} is a broken link`);
    if ((await stat(real)).isDirectory()) {
      if (ancestors.has(real)) throw Error(`Build path ${name} links back to a directory that contains it`);
      const within = new Set(ancestors).add(real);
      for (const child of (await readdir(real)).sort(compare)) await capture(join(name, child), within);
    } else {
      const bytes = await readFile(real);
      hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    }
  }
  for (const name of graphBuildInputs) {
    if (await exists(join(root, name))) await capture(name);
  }
  return hash.digest("hex");
}

export async function localBuild(scratch, path) {
  const input = resolve(path);
  const directory = (await stat(input)).isDirectory();
  if (!directory && extname(input) !== ".tgz") throw Error("Use a built package directory or a local .tgz");
  const sha256 = directory ? await buildDigest(input) : createHash("sha256").update(await readFile(input)).digest("hex");
  let root = directory ? await realpath(input) : input;
  if (!directory) {
    const prefix = join(scratch, "builds", sha256);
    root = join(prefix, "node_modules/pymtheg");
    if (!await exists(join(prefix, "package-lock.json")) || !await exists(join(root, "dist/cli/main.js"))) {
      await rm(prefix, { recursive: true, force: true });
      await mkdir(prefix, { recursive: true });
      const result = await measured({ command: "npm", args: [
        "install", "--offline", "--prefix", prefix, "--cache", join(scratch, "npm-cache"),
        "--userconfig", "/dev/null", "--globalconfig", join(scratch, "empty-npmrc"),
        "--ignore-scripts", "--no-audit", "--no-fund", "--no-update-notifier", input,
      ], cwd: prefix, log: join(prefix, "install"), seconds: 600 });
      if (result.code !== 0) throw Error("Offline candidate install failed. Use the release cache or an installed build directory.");
    }
    root = await realpath(root);
    await requireGraphInputs(root, "Installed tarball");
  }
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const entry = join(root, "dist/cli/main.js");
  if (manifest.name !== "pymtheg" || !await exists(entry)) throw Error("Candidate must contain a built Pymtheg CLI");
  return { entry, sha256, provenance: { package: `pymtheg@${manifest.version}`, source: directory ? "local build" : "local tarball", sha256,
    ...(directory ? { digestScheme: graphBuildDigestScheme } : {}), node: process.version } };
}
