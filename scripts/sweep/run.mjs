// SPDX-License-Identifier: MIT
import "../isolated-home.mjs";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { installation, installerCommand, missingPackages } from "./install.mjs";

const version = "0.1.0";
const languageExtensions = {
  typescript: /\.(?:ts|tsx|mts|cts)$/,
  go: /\.go$/,
  rust: /\.rs$/,
  javascript: /\.(?:js|jsx|mjs|cjs)$/,
};
const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const environment = { ...process.env, LC_ALL: "C.UTF-8" };
delete environment.NODE_OPTIONS; // Measure the released CLI with Node's default heap.

// Exported for tests, which fetch a local fixture repository over file.
export const gitEnvironment = {
  ...environment,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_COUNT: "0",
  GIT_ALLOW_PROTOCOL: "https",
  GIT_TERMINAL_PROMPT: "0",
};
delete gitEnvironment.GIT_CONFIG_PARAMETERS;
delete gitEnvironment.GIT_DIR;
delete gitEnvironment.GIT_WORK_TREE;

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function tail(path) {
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const bytes = Buffer.alloc(Math.min(32_768, size));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, size - bytes.length);
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

export async function measured({ command, args, cwd, log, seconds, env = environment, foreground = false }) {
  const started = performance.now();
  const stdout = openSync(`${log}.out`, "w");
  const stderr = openSync(`${log}.err`, "w");
  let code, signal;
  try {
    [code, signal] = await new Promise((accept, reject) => {
      const child = spawn("/usr/bin/time", [
        "-q", "-f", "%M %U %S", "-o", `${log}.rss`, "timeout", ...(foreground ? ["--foreground"] : []),
        "--verbose", "--kill-after=10s",
        `${Math.max(seconds, 0.001)}s`, "prlimit", "--core=0:0", "--", command, ...args,
      ], { cwd, env, stdio: ["ignore", stdout, stderr] });
      child.once("error", reject);
      child.once("close", (exitCode, exitSignal) => accept([exitCode, exitSignal]));
    });
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  const wallSeconds = Math.round(performance.now() - started) / 1000;
  const [rss = "", user = "", system = ""] = (await readFile(`${log}.rss`, "utf8")).trim().split(/\s+/);
  const peakRssKiB = /^[1-9]\d*$/.test(rss) ? Number(rss) : null;
  return { code, ...(signal ? { signal } : {}), wallSeconds, peakRssKiB,
    ...(user && system && { cpuSeconds: Number(user) + Number(system) }) };
}

function clean(raw, root, scratch) {
  const relative = stripVTControlCharacters(String(raw).replaceAll(`${root}/`, "").replaceAll(root, ".")
    .replaceAll(scratch, "$PYM_SCRATCH")
    .replaceAll(process.execPath, "node"))
    .replace(/0x[\da-f]{6,}/gi, "[address]")
    // C0 controls other than tab and line feed, and DEL.
    .replace(/[\p{Cc}--[\t\n\x80-\x9f]]/gv, "");
  return process.env.HOME ? relative.replaceAll(process.env.HOME, "~") : relative;
}

export function processFailure(result, stderr, errorMessage) {
  const lines = stderr.trimEnd().split("\n").filter(Boolean);
  const stderrTail = lines.slice(-6).map((line) => line.slice(0, 260));
  const lastProgress = lines.findLast((line) => /^graph \S+.*: \d+\/\d+/.test(line));
  const memoryMessage = lines.find((line) =>
    /FATAL ERROR: .*heap out of memory|FATAL ERROR: .*Allocation failed.*memory|terminate called after throwing an instance of 'std::bad_alloc'/i.test(line));
  const outcome = result.code === 124 || /timeout: sending signal (?:TERM|KILL)/.test(stderr)
    ? "wall-limit"
    : memoryMessage ? "killed-for-memory" : "crashed";
  return { outcome, ...result,
    ...(memoryMessage && outcome === "killed-for-memory" ? { memoryMessage: memoryMessage.slice(0, 260) } : {}),
    ...(lastProgress ? { lastProgress: lastProgress.slice(0, 260) } : {}),
    ...(errorMessage ? { message: errorMessage.slice(0, 300) } : {}), stderrTail };
}

export function reasonFamily(reason) {
  return reason
    .replace(/\b[Ss]yntax error at line \d+, column \d+: /, "Syntax error: ")
    .replace(/\bsyntax error in lines? \d+(?:–\d+)?: /, "Syntax error: ")
    .replace(/^line \d+, column \d+: /, "Syntax error: ")
    .replace(/^\d+:\d+: /, "")
    .replace(/ Found: ".*"\.$/, "");
}

// Each stored resolution class separately. A 0.1.0 CLI reports no library
// count (schema 3 has none); a library link is never resolved in the checkout.
export function linkShares({ links, ambiguous, unresolved, library }) {
  const outside = library ?? 0;
  const resolved = links - ambiguous - unresolved - outside;
  if (![links, resolved, ambiguous, unresolved, outside].every((value) => Number.isSafeInteger(value) && value >= 0))
    throw Error("Invalid released graph link counts");
  const classes = { resolved, ambiguous, unresolved, ...(library === undefined ? {} : { library }) };
  return {
    total: links,
    ...classes,
    percentages: links ? Object.fromEntries(Object.entries(classes)
      .map(([key, count]) => [key, Math.round(10_000 * count / links) / 100])) : null,
  };
}

export function lineForOffset(source, offset) {
  return source.slice(0, offset).split("\n").length;
}

export function selectSearchSample(matches, language) {
  return matches?.find(({ file, id }) =>
    languageExtensions[language].test(file) && /^symbol:[a-f0-9]{64}$/.test(id));
}

export async function summarizeIndex(report, locate, redact = (value) => value) {
  const groups = new Map();
  for (const entry of report.failedFiles) {
    const message = redact(entry.reason);
    const reason = reasonFamily(message);
    const key = JSON.stringify([entry.language, reason]);
    if (!groups.has(key)) groups.set(key, { language: entry.language, reason, count: 0, files: [], examples: [] });
    const group = groups.get(key);
    group.count++;
    group.files.push(entry.path);
    if (group.examples.length < 2) {
      group.examples.push({ file: entry.path, line: await locate(entry), message: message.slice(0, 260) });
    }
  }
  const { report: details, complete } = report.sync;
  const errors = Object.fromEntries(["errors", "analysisErrors", "resolutionErrors"].map((key) => {
    const entries = details[key];
    return [key, { count: entries.length, examples: entries.slice(0, 2).map((entry) => ({
      ...(entry.path ? { file: entry.path } : { module: entry.module }),
      message: redact(entry.message).slice(0, 260),
    })) }];
  }));
  return {
    complete,
    fileCounts: Object.fromEntries(report.modules.map(({ id, files }) => [id, files])),
    symbolCount: report.counts.symbols,
    partialFileCount: report.counts.partial,
    failedFileCount: report.failedFiles.length,
    failures: [...groups.values()].sort((a, b) => b.count - a.count || compare(a.reason, b.reason) || compare(a.language ?? "", b.language ?? "")),
    links: linkShares(report.counts),
    ...(Object.values(errors).some(({ count }) => count > 0) ? { errors } : {}),
  };
}

async function checkedSelection(path) {
  const repos = JSON.parse(await readFile(path, "utf8"));
  const owners = new Set();
  const ids = new Set();
  for (const repo of repos) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo.id) || repo.id.split("/").some((part) => /^\.+$/.test(part)) ||
        repo.url !== `https://github.com/${repo.id}.git` || !/^[0-9a-f]{40}$/.test(repo.commit) ||
        !["typescript", "go", "rust"].includes(repo.language)) {
      throw Error("Expected a public GitHub URL, repository ID, full commit SHA and supported language");
    }
    const id = repo.id.toLowerCase();
    const owner = `${repo.language}:${id.split("/")[0]}`;
    if (ids.has(id)) throw Error(`Duplicate repository: ${repo.id}`);
    if (owners.has(owner)) throw Error(`Duplicate owner in language: ${owner}`);
    ids.add(id);
    owners.add(owner);
  }
  return repos;
}

// C-74: an independent package root. A pin's checkout can hold a package
// root with its own tracked npm manifest and lockfile that the root install
// does not reach. One such root per exact pin, listed in
// sweep/install-roots.json, is prepared with the same script-free, frozen
// installer and completeness rule as the checkout root. Only independent
// npm roots are supported.
const npmLockfiles = ["npm-shrinkwrap.json", "package-lock.json"];
const otherLockfiles = ["pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"];
const installRootPath = /^[\w.@+-]+(?:\/[\w.@+-]+)*$/;
const installRootForbidden = new Set([".", "..", ".git", ".pymtheg", "node_modules"]);

/** The configured independent root of each exact pin, checked. */
export function checkedInstallRoots(config) {
  if (config?.schema !== 1 || !Array.isArray(config.pins)) throw Error("Expected install roots schema 1 with a pins list");
  const selected = new Map();
  for (const pin of config.pins) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(pin?.id) || !/^[0-9a-f]{40}$/.test(pin.commit) || "roots" in pin) {
      throw Error("Each install root pin needs a repository ID, a full commit SHA and one root");
    }
    const path = pin.root;
    if (typeof path !== "string" || !installRootPath.test(path) ||
        path.split("/").some((part) => installRootForbidden.has(part))) {
      throw Error(`Install root must be a relative path inside the checkout: ${JSON.stringify(path)}`);
    }
    const key = `${pin.id.toLowerCase()}@${pin.commit}`;
    if (selected.has(key)) throw Error(`Duplicate install root pin: ${pin.id}`);
    selected.set(key, path);
  }
  return selected;
}

/** The root configured for this exact pin (id and commit), or undefined. */
export function installRootFor(selected, repo) {
  return selected.get(`${repo.id.toLowerCase()}@${repo.commit}`);
}

/**
 * The root a run prepares for a pin: from the verified selection alone, and
 * only in installed mode. Anything a manifest row carries is ignored.
 */
export function effectiveInstallRoot(selected, repo, installed) {
  return installed && selected ? installRootFor(selected, repo) : undefined;
}

/**
 * A stored record is reusable only under the install-root policy it was
 * measured with: adding, removing or changing a pin's root reruns it.
 */
export function receiptMatchesInstallRoot(record, path) {
  return (record.installRoot ?? null) === (path ?? null);
}

/**
 * Why a configured root cannot be prepared, decided from the tracked listing
 * (`git ls-tree -rz`) and the fresh checkout before any installer runs, or
 * undefined when it can. No workspace scope may reach the root: neither the
 * checkout root, nor any directory above the root, nor the root itself may
 * declare workspaces. The manifest and an npm lockfile must be tracked
 * regular files in the root's own directory, with no other package manager's
 * lockfile, no non-npm `packageManager` and no project `.npmrc`, and every
 * path part must be a real directory inside the checkout.
 */
export async function installRootProblem(checkout, listing, path) {
  const tracked = new Map();
  for (const item of listing.split("\0")) {
    const tab = item.indexOf("\t");
    if (tab >= 0) tracked.set(item.slice(tab + 1), item.slice(0, tab).split(" ")[0]);
  }
  const parts = path.split("/");
  for (let depth = 0; depth <= parts.length; depth++) {
    const prefix = parts.slice(0, depth).map((part) => `${part}/`).join("");
    const mode = tracked.get(`${prefix}package.json`);
    let manifest;
    if (mode === "100644") {
      try {
        manifest = JSON.parse(await readFile(join(checkout, `${prefix}package.json`), "utf8"));
      } catch {
        manifest = null;
      }
      if (typeof manifest !== "object") manifest = null;
      if (manifest === null) return "unreadable-manifest";
    } else if (mode) return "irregular-manifest";
    if (manifest?.workspaces !== undefined || tracked.has(`${prefix}pnpm-workspace.yaml`))
      return depth === parts.length ? "root-declares-workspaces" : "ancestor-workspaces";
    if (depth === parts.length) {
      if (!manifest) return "untracked-manifest";
      if (manifest.packageManager !== undefined && !/^npm@/.test(manifest.packageManager)) return "not-npm";
    }
  }
  let directory = checkout;
  for (const part of parts) {
    directory = join(directory, part);
    const stat = await lstat(directory).catch(() => undefined);
    if (!stat?.isDirectory()) return "not-a-directory";
  }
  const real = await realpath(directory);
  if (!real.startsWith(`${await realpath(checkout)}/`)) return "outside-checkout";
  if (tracked.has(`${path}/.npmrc`) || await exists(join(directory, ".npmrc"))) return "project-npm-config";
  for (const name of otherLockfiles)
    if (tracked.has(`${path}/${name}`) || await exists(join(directory, name))) return "not-npm";
  let locked = false;
  for (const name of npmLockfiles) {
    const mode = tracked.get(`${path}/${name}`);
    if (mode === "100644") locked = true;
    else if (mode || await exists(join(directory, name))) return "untracked-lockfile";
  }
  return locked ? undefined : "missing-lockfile";
}

/**
 * Every path in the checkout outside `.git` and the skipped directories,
 * with its type and mode, and the SHA-256 of a regular file's bytes or a
 * symbolic link's target. Two states differ when a preparation step added,
 * removed or changed anything, whatever the sizes and times.
 */
export async function checkoutState(checkout, skip = new Set()) {
  const state = new Map();
  const walk = async (base) => {
    for (const entry of (await readdir(join(checkout, base), { withFileTypes: true })).sort((a, b) => compare(a.name, b.name))) {
      const path = base ? `${base}/${entry.name}` : entry.name;
      if (path === ".git" || skip.has(path)) continue;
      const full = join(checkout, path);
      const stat = await lstat(full);
      if (stat.isDirectory()) {
        state.set(path, `d:${stat.mode}`);
        await walk(path);
      } else if (stat.isSymbolicLink()) {
        state.set(path, `l:${await readlink(full)}`);
      } else if (stat.isFile()) {
        state.set(path, `f:${stat.mode}:${createHash("sha256").update(await readFile(full)).digest("hex")}`);
      } else state.set(path, `o:${stat.mode}`);
    }
  };
  await walk("");
  return state;
}

/**
 * What a configured root could load that this run did not install. Only a
 * real, confined root is searched: a root that is (or passes through) a
 * symbolic link is never followed, so a refused root cannot lead outside the
 * checkout. Inside the root, a symbolic link whose target stays in the
 * checkout is followed as an alias (each real directory once, so cycles
 * end), and a link that leaves the checkout is reported as external.
 * Returns the `node_modules` directories found, under the paths through
 * which they are reached, and the external links.
 */
export async function nestedDependencyDirectories(checkout, path) {
  const found = [];
  const external = [];
  const top = await realpath(checkout);
  let directory = checkout;
  for (const part of path.split("/")) {
    directory = join(directory, part);
    const stat = await lstat(directory).catch(() => undefined);
    if (!stat?.isDirectory()) return { found, external };
  }
  const inside = (real) => real === top || real.startsWith(`${top}/`);
  if (!inside(await realpath(directory))) return { found, external };
  const seen = new Set();
  const walk = async (shown, actual) => {
    const real = await realpath(actual);
    if (seen.has(real)) return;
    seen.add(real);
    const entries = await readdir(actual, { withFileTypes: true });
    for (const entry of entries.sort((a, b) => compare(a.name, b.name))) {
      const childShown = `${shown}/${entry.name}`;
      let childActual = join(actual, entry.name);
      if (entry.isSymbolicLink()) {
        let target;
        try {
          target = await realpath(childActual);
        } catch {
          continue; // A dangling link loads nothing.
        }
        if (!inside(target)) {
          external.push(childShown);
          continue;
        }
        if (!(await lstat(target)).isDirectory()) continue;
        childActual = target;
      } else if (!entry.isDirectory()) continue;
      if (entry.name === "node_modules") found.push(childShown);
      else await walk(childShown, childActual);
    }
  };
  await walk(path, directory);
  return { found, external };
}

export function changedPaths(before, after) {
  const changed = [];
  for (const [path, value] of before) if (after.get(path) !== value) changed.push(path);
  for (const path of after.keys()) if (!before.has(path)) changed.push(path);
  return changed.sort(compare);
}

async function installRelease(scratch) {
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
export const graphBuildDigestScheme = "graph-runtime-v2";
const goRuntimeFiles = ["src/graph/languages/go/toolchain/golinks.go", "src/graph/languages/go/stdlib/table.txt.gz"];
export const graphBuildInputs = ["package.json", "package-lock.json", "dist", "grammars", ...goRuntimeFiles];
export const requiredGraphBuildFiles = ["package.json", "dist/cli/main.js",
  "grammars/go/tree-sitter-go.wasm", "grammars/rust/tree-sitter-rust.wasm", ...goRuntimeFiles];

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

async function corpusSize(root, listing) {
  const files = Object.fromEntries(Object.keys(languageExtensions).map((key) => [key, 0]));
  const lines = { ...files };
  const samples = {};
  for (const item of listing.split("\0")) {
    const tab = item.indexOf("\t");
    if (tab < 0 || !/^100(?:644|755) blob /.test(item.slice(0, tab))) continue;
    const path = item.slice(tab + 1);
    const language = Object.keys(languageExtensions).find((key) => languageExtensions[key].test(path));
    if (!language) continue;
    const source = await readFile(join(root, path));
    files[language]++;
    lines[language] += source.reduce((total, byte) => total + (byte === 10), 0)
      + (source.length > 0 && source.at(-1) !== 10 ? 1 : 0);
    samples[language] ??= path;
  }
  return { files, lines, samples };
}

// toolchain: "go" or "rust" for an opt-in offline toolchain run (C-43 adds Rust).
// installRoot: C-74's configured independent root for this pin, from the
// verified selection (effectiveInstallRoot); installed mode only.
// rustInputs: C-109's declaration file for this pin (Rust mode only), bound
// through the CLI's own machine-local setting after init answers --trust.
export async function runRepository(repo, release, scratch, limitSeconds, installed, toolchain, installRoot, rustInputs) {
  // A retry gets a distinct directory even if a previous child is winding down.
  const work = join(scratch, "work", ...repo.id.split("/"), repo.commit, randomUUID());
  const root = join(work, "checkout");
  const record = { id: repo.id, language: repo.language, commit: repo.commit,
    attempt: relative(scratch, work), limitSeconds,
    ...(installed && installRoot ? { installRoot } : {}), queries: [] };
  const started = performance.now();
  let peak = null;
  let stage = "prepare";
  const redact = (message) => clean(message, root, scratch);
  const elapsed = () => Math.round(performance.now() - started) / 1000;
  const finalize = (outcome, failure) => ({ ...record, outcome, ...(failure ? { failure } : {}),
    wallSeconds: elapsed(), peakRssKiB: peak });
  const run = async (label, command, args, env, foreground, cwd = root) => {
    stage = label;
    const log = join(work, label);
    const seconds = limitSeconds - elapsed();
    if (seconds <= 0) throw { outcome: "wall-limit", stage };
    const process = await measured({ command, args, cwd, log, seconds, env, foreground });
    if (process.peakRssKiB !== null) peak = Math.max(peak ?? 0, process.peakRssKiB);
    return { process, log };
  };
  const fail = async ({ process, log }, message) => {
    throw { ...processFailure(process, redact(await tail(`${log}.err`)), message && redact(message)), stage };
  };
  const git = async (label, ...args) => {
    const runResult = await run(label, "git", ["-c", "core.hooksPath=/dev/null", ...args], gitEnvironment);
    if (runResult.process.code !== 0) await fail(runResult);
    return readFile(`${runResult.log}.out`, "utf8");
  };
  const cli = async (label, args, expectedCommand) => {
    // Source-only CLI calls have no toolchain children. Keep timeout alive
    // after a forced kill so GNU time can collect the CLI's peak RSS.
    const runner = installed ? "unshare" : process.execPath;
    const argv = installed
      ? ["--user", "--map-root-user", "--net", "--", process.execPath, release.entry, ...args]
      : [release.entry, ...args];
    const runResult = await run(label, runner, argv, environment, !toolchain);
    let body;
    // Exit 2 with a normal graph response means incomplete, so keep its facts.
    if ([0, 2, 3].includes(runResult.process.code)) {
      try {
        body = JSON.parse(await readFile(`${runResult.log}.out`, "utf8"));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    if (expectedCommand) {
      if (body?.schema !== "pymtheg.graph/v1" || body.command !== expectedCommand ||
          ![0, 2].includes(runResult.process.code) || body.exitCode !== runResult.process.code || !body.counts) {
        const message = body?.error?.message ?? ([0, 2, 3].includes(runResult.process.code)
          ? "Expected a released graph JSON response" : undefined);
        await fail(runResult, message);
      }
    } else if (runResult.process.code === 2 && label === "init" && body?.created === true &&
        body.root === root && body.documentation?.status === "unavailable") {
      // Init already created the workspace and reports the documentation preview
      // separately. The graph sweep can proceed with that workspace.
      record.documentationPreview = "unavailable";
    } else if (runResult.process.code !== 0) {
      await fail(runResult, body?.documentation?.message ?? body?.error?.message);
    }
    return { ...runResult.process, body };
  };
  const graph = (label, command, ...args) => cli(label, ["graph", command, ...args, "--root", ".", "--json"], command);
  const query = async (command, ...args) => {
    const response = await graph(`query-${command}`, command, ...args, "--no-sync", "--limit", "25");
    const { body } = response;
    record.queries.push({ command, status: body.status, exitCode: response.code,
      resultCounts: body.resultCounts, truncated: body.truncated });
    return body.data;
  };
  const locate = async (entry) => {
    if (!entry.range) return null;
    const path = resolve(root, entry.path);
    if (!path.startsWith(`${root}/`)) return null;
    return lineForOffset(await readFile(path, "utf8"), entry.range.start);
  };
  try {
    await mkdir(root, { recursive: true });
    await git("git-init", "init", "--template=", "--quiet");
    await git("fetch", "fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", repo.url, repo.commit);
    await git("checkout", "checkout", "--quiet", "--detach", "FETCH_HEAD");
    if ((await git("verify", "rev-parse", "--verify", "HEAD")).trim() !== repo.commit) {
      throw Error("Checkout does not match the pinned commit");
    }
    const tracked = await git("tree", "ls-tree", "-rz", "--full-tree", "HEAD");
    stage = "size";
    const { files, lines, samples } = await corpusSize(root, tracked);
    record.trackedSource = { files, lines };
    if (installed) {
      stage = "install";
      // One package root: the checkout root, or a configured independent root.
      // Its outcome, and a failure with the record outcome it implies.
      const prepare = async (directory, label, options) => {
        const setup = await installation(directory, scratch, options);
        if (setup.status) return { entry: setup, outcome: "install-unavailable" };
        const { manager, version: expected, prefix = [], args, env } = setup;
        const entry = { manager, args: args.map(redact), status: "failed" };
        let command;
        try {
          command = await installerCommand(setup, scratch);
        } catch (error) {
          entry.reason = "installer-download-failed";
          return { entry, outcome: "install-unavailable", failure: { stage, message: redact(error.message) } };
        }
        const probe = await run(`${label}-version`, command, [...prefix, "--version"], env, false, directory);
        const version = (await readFile(`${probe.log}.out`, "utf8")).trim().replace(/^v(?=\d)/, "");
        if (probe.process.code !== 0 || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version) || expected && version !== expected) {
          entry.reason = "installer-version-unavailable";
          return { entry, outcome: "install-unavailable", failure: { stage, code: probe.process.code } };
        }
        entry.version = version;
        const install = await run(label, command, [...prefix, ...args], env, false, directory);
        entry.status = install.process.code === 0 ? "installed" : "failed";
        entry.exitCode = install.process.code;
        if (install.process.code !== 0) {
          const stderr = redact(await tail(`${install.log}.err`));
          const diagnostic = /\b(?:ERESOLVE|EUSAGE|ENOSPC|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ERR_PNPM_[A-Z_]+)\b/.exec(stderr)?.[0];
          if (diagnostic) entry.reason = diagnostic;
          const { outcome, ...details } = processFailure(install.process, stderr);
          return { entry, outcome: outcome === "wall-limit" ? outcome : "install-unavailable", failure: { ...details, stage } };
        }
        // Exit 0 is not enough (an `omit=dev` configuration installs without
        // the typings): every declared package must be on disk.
        const missing = await missingPackages(directory);
        if (missing.length) {
          entry.status = "incomplete";
          entry.reason = "incomplete-install";
          entry.missing = missing.slice(0, 20);
          entry.missingCount = missing.length;
          return { entry, outcome: "install-unavailable", failure: { stage } };
        }
        return { entry };
      };
      // C-74: the configured root is checked on the fresh checkout, before
      // any installer runs.
      const rootProblem = record.installRoot && await installRootProblem(root, tracked, record.installRoot);
      // This Nest pin documents the peer resolution mode in CONTRIBUTING.md.
      const prepared = await prepare(root, "install", {
        legacyPeerDeps: repo.id === "nestjs/nest" &&
          repo.commit === "085f83a168e9edbedfe9560428dcfd270073ae00",
      });
      record.install = prepared.entry;
      if (prepared.outcome) return finalize(prepared.outcome, prepared.failure);
      if (record.installRoot) {
        // C-74: after the root install, the configured root. The record says
        // whether the measured graph has it installed; an attempt whose graph
        // inputs cannot be accounted for is declined.
        stage = "install-roots";
        const path = record.installRoot;
        const decline = (reason, details) => {
          Object.assign(record.install, { preparation: "declined", reason, ...details });
          return finalize("install-unavailable", { stage });
        };
        // Dependency directories anywhere in the configured root that this
        // run did not install (tracked, or made by the root install) would
        // be analysed as if prepared.
        // A link out of the checkout could load anything.
        const reachable = await nestedDependencyDirectories(root, path);
        if (reachable.external.length) return decline("unaccounted-external-link", { unaccounted: reachable.external.slice(0, 5) });
        if (reachable.found.length) return decline("unaccounted-dependencies", { unaccounted: reachable.found.slice(0, 5) });
        // The root install must have left the configured root as checked out.
        const status = await git("install-roots-status", "status", "--porcelain=v1", "-z", "--untracked-files=all",
          "--ignored=matching", "--", path);
        if (status) return decline("changed-before-install", {
          unaccounted: status.split("\0").filter(Boolean).slice(0, 5).map((line) => redact(line.slice(3))) });
        if (rootProblem) {
          record.install.root = { path, status: "unsupported", reason: rootProblem };
          record.install.preparation = "root-only";
        } else {
          const before = await checkoutState(root);
          const nested = await prepare(join(root, path), "install-root", {});
          record.install.root = { path, ...nested.entry,
            ...(nested.failure?.stderrTail && { stderrTail: nested.failure.stderrTail }) };
          if (nested.outcome === "wall-limit") return finalize("wall-limit", { ...nested.failure, root: path });
          if (nested.outcome) await rm(join(root, path, "node_modules"), { recursive: true, force: true });
          record.install.preparation = nested.outcome ? "root-only" : "configured-root";
          // Only the prepared root's node_modules may differ, byte for byte.
          // The prepared root's node_modules is exempt only when it is that
          // root's own real directory, not a link to dependencies elsewhere.
          const modules = join(root, path, "node_modules");
          const own = !nested.outcome && (await lstat(modules).catch(() => undefined))?.isDirectory() &&
            await realpath(modules) === join(await realpath(root), path, "node_modules");
          const after = await checkoutState(root, new Set(own ? [`${path}/node_modules`] : []));
          const changed = changedPaths(before, after);
          if (changed.length) return decline("unaccounted-preparation-change", {
            unaccounted: changed.slice(0, 5).map(redact), unaccountedCount: changed.length });
        }
      }
    }
    stage = "init";
    // Never use project-supplied Pymtheg settings. init creates default settings.
    if (await exists(join(root, ".pymtheg"))) throw Error("Checkout contains existing Pymtheg settings or storage");
    // Since C-44 only this machine's trust answer turns a toolchain route on:
    // a toolchain mode answers --trust (in the run's isolated configuration
    // folder, scripts/isolated-home.mjs), and the committed settings turn the
    // other route off, which committed settings may still do.
    await cli("init", ["init", ".", "--name", repo.id, ...(toolchain ? ["--trust"] : []), "--format", "json"]);
    if (rustInputs) {
      if (toolchain !== "rust") throw Error("Declared Rust inputs need the Rust toolchain mode");
      // C-109: the same machine-local setting a user records, in the run's
      // isolated configuration; nothing in the checkout declares inputs.
      record.rustInputs = { declaration: createHash("sha256").update(await readFile(rustInputs)).digest("hex") };
      await cli("rust-inputs", ["trust", "--rust-inputs", rustInputs, "."]);
    }
    if (toolchain) {
      const path = join(root, ".pymtheg/settings.json");
      const settings = JSON.parse(await readFile(path, "utf8"));
      const other = toolchain === "go" ? "rust" : "go";
      settings.graph = { ...settings.graph, toolchain: { [other]: false } };
      await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`);
    }
    const cold = await graph("cold", "index");
    record.cold = { wallSeconds: cold.wallSeconds, cpuSeconds: cold.cpuSeconds, peakRssKiB: cold.peakRssKiB, exitCode: cold.code, status: cold.body.status };
    record.index = await summarizeIndex(cold.body, locate, redact);
    if (toolchain === "go") {
      const state = cold.body.toolchain?.go;
      if (!state) throw Error("Go toolchain run did not report its state");
      const { version, configuration, packages, universeClean, errors, upgradedLinks, confirmedLinks, verifiedSets, disagreements } = state;
      record.toolchain = { state: state.state, ...(state.reason && { reason: redact(state.reason) }),
        version, configuration, packages, universeClean, errorCount: errors?.length,
        upgradedLinks, confirmedLinks, verifiedSets, disagreements };
    } else if (toolchain === "rust") {
      record.toolchain = rustToolchainRecord(cold.body.toolchain?.rust, redact);
    } else if (cold.body.toolchain) throw Error("Unexpected toolchain state in a default source-only run");
    const warm = await graph("warm", "index");
    record.warm = { wallSeconds: warm.wallSeconds, cpuSeconds: warm.cpuSeconds, peakRssKiB: warm.peakRssKiB, exitCode: warm.code,
      status: warm.body.status, unchanged: warm.body.sync.report.unchanged };
    if (toolchain) record.warmToolchainState = warm.body.toolchain?.[toolchain]?.state ?? "absent";
    if (toolchain === "rust") {
      // C-109: cold and warm cache provenance.
      const [coldRust, warmRust] = [cold, warm].map((step) => step.body.toolchain?.rust);
      record.warmToolchainCached = warmRust?.cached === true;
      record.warmToolchainSameKey = typeof coldRust?.key === "string" && coldRust.key === warmRust?.key;
    }
    await query("status");
    const found = await query("search", "init");
    const sample = selectSearchSample(found?.matches, repo.language);
    if (sample) {
      record.querySample = { file: sample.file, line: sample.line, name: sample.name };
      await query("callees", sample.id);
    }
    const path = sample?.file ?? samples[repo.language];
    if (path) await query("file", path);
    return finalize("finished");
  } catch (error) {
    if (error.outcome) {
      const { outcome, ...failure } = error;
      return finalize(outcome, failure);
    }
    return finalize("crashed", { stage, message: redact(error.message).slice(0, 300) });
  }
}

async function writeAtomic(path, data) {
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, path);
}

/** Each opt-in mode runs on the pins of one language. */
export const modeLanguage = { installed: "typescript", "go-toolchain": "go", "rust-toolchain": "rust" };

/**
 * C-43: the Rust route's public record. Reasons go through redact (no
 * machine paths); a partial index lists how many causes it found.
 */
export function rustToolchainRecord(state, redact) {
  if (!state) throw Error("Rust toolchain run did not report its state");
  const { version, configuration, partial, upgradedLinks, upgradedSeen, upgradedNoneSeen, confirmedLinks, disagreements, withheld, libraryAnswers } = state;
  // D17 clarified: the upgrades by selection label, so the public record
  // gives Level 2 counting only none-seen links beside the route’s figure.
  return { state: state.state, ...(state.reason && { reason: redact(state.reason) }),
    version, configuration, ...(partial && { partialCount: partial.length }),
    upgradedLinks, upgradedSeen, upgradedNoneSeen, confirmedLinks, disagreements, withheld, libraryAnswers,
    // C-109: commits, trees and digests only; the report has no machine paths.
    ...(state.inputs && { cached: state.cached === true, inputs: state.inputs }) };
}

/**
 * C-109: each `REPO@COMMIT=DECLARATION` binding names one selected Rust pin
 * exactly and an absolute declaration file; anything else is refused before
 * any run. The digest covers every binding's pin and declaration bytes, so
 * records from other inputs are never reused.
 */
export async function rustInputBindings(values, repos, toolchain) {
  const bindings = new Map();
  if (!values.length) return Object.assign(bindings, { digest: "" });
  if (toolchain !== "rust") throw Error("--rust-inputs needs --rust-toolchain");
  const hash = createHash("sha256");
  for (const value of [...values].sort()) {
    const match = /^([^@=\s]+)@([0-9a-f]{40})=(\/.+)$/.exec(value);
    if (!match) throw Error(`--rust-inputs ${value}: use REPO@COMMIT=/absolute/declaration.json`);
    const [, id, commit, file] = match;
    if (!repos.some((repo) => repo.id === id && repo.commit === commit))
      throw Error(`--rust-inputs ${id}@${commit} is not a selected Rust pin`);
    if (bindings.has(`${id}@${commit}`)) throw Error(`--rust-inputs ${id}@${commit} is bound twice`);
    bindings.set(`${id}@${commit}`, file);
    hash.update(`${id}@${commit}\0`).update(await readFile(file)).update("\0");
  }
  return Object.assign(bindings, { digest: hash.digest("hex").slice(0, 16) });
}

async function main() {
  const { values } = parseArgs({ options: {
    manifest: { type: "string", default: "sweep/repos.json" },
    scratch: { type: "string", default: process.env.PYM_SCRATCH },
    parallel: { type: "string", default: "1" },
    "wall-minutes": { type: "string", default: "60" },
    "local-build": { type: "string" },
    installed: { type: "boolean" },
    "go-toolchain": { type: "boolean" },
    "rust-toolchain": { type: "boolean" },
    // C-109: REPO@COMMIT=DECLARATION, one per pin (Rust mode only).
    "rust-inputs": { type: "string", multiple: true },
    "serial-pin": { type: "string", multiple: true },
    "retry-unfinished": { type: "boolean" },
    output: { type: "string" },
    "install-roots": { type: "string", default: fileURLToPath(new URL("../../sweep/install-roots.json", import.meta.url)) },
  } });
  const parallel = Number(values.parallel);
  const limitSeconds = 60 * Number(values["wall-minutes"]);
  if (!values.scratch || !Number.isInteger(parallel) || parallel < 1 || parallel > 12 ||
      !Number.isFinite(limitSeconds) || limitSeconds <= 0) {
    throw Error("Use --scratch (or PYM_SCRATCH), --parallel 1..12 and a positive --wall-minutes");
  }
  const scratch = resolve(values.scratch);
  const opted = ["installed", "go-toolchain", "rust-toolchain"].filter((name) => values[name]);
  if (opted.length > 1) throw Error("Choose one opt-in mode per run");
  const mode = opted[0] ?? "source-only (default)";
  const toolchain = values["go-toolchain"] ? "go" : values["rust-toolchain"] ? "rust" : undefined;
  const repos = (await checkedSelection(values.manifest)).filter((repo) =>
    !opted.length || repo.language === modeLanguage[mode]);
  const rustInputs = await rustInputBindings(values["rust-inputs"] ?? [], repos, toolchain);
  const selectedRoots = values.installed
    ? checkedInstallRoots(JSON.parse(await readFile(values["install-roots"], "utf8"))) : undefined;
  const rootOf = (repo) => effectiveInstallRoot(selectedRoots, repo, values.installed);
  const release = values["local-build"] ? await localBuild(scratch, values["local-build"]) : await installRelease(scratch);
  const recordsDirectory = values.installed
    ? join(scratch, "installed-records", createHash("sha256").update(await readFile(new URL("./install.mjs", import.meta.url)))
      .update(await readFile(new URL(import.meta.url))).digest("hex"), release.sha256 ?? "release")
    : toolchain ? join(scratch, `${toolchain}-toolchain-records`, release.sha256 ?? "release",
      ...(rustInputs.size ? [`inputs-${rustInputs.digest}`] : []))
    : join(scratch, release.sha256 ? "build-records" : "records", release.sha256 ?? "");
  const outputPath = values.output ? resolve(values.output) : join(scratch, `results${mode === "source-only (default)" ? "" : `-${mode}`}${release.sha256 ? `-${release.sha256}` : ""}.json`);
  await mkdir(recordsDirectory, { recursive: true });
  const records = new Map();
  const recordPath = (repo) => join(recordsDirectory, ...repo.id.split("/"), `${repo.commit}.json`);
  for (const repo of repos) {
    const path = recordPath(repo);
    if (await exists(path)) {
      const record = JSON.parse(await readFile(path, "utf8"));
      if (receiptMatchesInstallRoot(record, rootOf(repo)) &&
          (!values["retry-unfinished"] || record.outcome === "finished" || record.outcome === "install-unavailable"))
        records.set(repo.id, record);
    }
  }
  const pending = repos.filter((repo) => !records.has(repo.id));
  const saveResults = () => writeAtomic(outputPath, [
    "{", `  "release": ${JSON.stringify(release.provenance)},`, `  "mode": ${JSON.stringify(mode)},`, '  "repos": [',
    [...records].sort(([a], [b]) => compare(a, b)).map(([, record]) => `    ${JSON.stringify(record)}`).join(",\n"),
    "  ]", "}", "",
  ].join("\n"));
  await saveResults();
  console.error(`${pending.length} pending; ${records.size} recorded; ${parallel} workers`);
  // Serialize writes to the aggregate while each worker uses independent checkouts.
  let output = Promise.resolve();
  const run = async (repo) => {
    console.error(`${repo.id} started`);
    const record = await runRepository(repo, release, scratch, limitSeconds, values.installed, toolchain, rootOf(repo),
      rustInputs.get(`${repo.id}@${repo.commit}`));
    await mkdir(join(recordsDirectory, ...repo.id.split("/")), { recursive: true });
    await writeAtomic(recordPath(repo), `${JSON.stringify(record)}\n`);
    records.set(repo.id, record);
    output = output.then(saveResults);
    await output;
    console.error(`${repo.id} ${record.outcome} (${record.wallSeconds} s)`);
  };
  const serial = new Set(values["serial-pin"]);
  const ordinary = pending.filter(({ id }) => !serial.has(id));
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let repo; (repo = ordinary.shift()); ) await run(repo);
  }));
  for (const repo of pending.filter(({ id }) => serial.has(id))) await run(repo);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
