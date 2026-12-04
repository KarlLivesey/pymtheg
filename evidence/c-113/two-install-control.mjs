// SPDX-License-Identifier: MIT
// C-113 two-install control. For each pnpm route, two fresh checkouts with
// the same frozen lockfile (one local tarball dependency) are installed one
// after the other through the installer under test, sharing one sweep
// scratch folder as the sweep does. Before and after the second install the
// first checkout's installed files are measured: device and inode,
// nanosecond ctime and mtime, hard-link count and SHA-256. A route is
// isolated when the second install left all of them unchanged and the two
// checkouts share no installed inode.
//
//   node evidence/c-113/two-install-control.mjs --installer <install.mjs>
//     --label <name> --output <receipt.json> [--spellings]
//
// --spellings adds shared-store controls for the native pnpm 12.0.0 copy
// flag, environment and project .npmrc, plus Corepack pnpm 12.25.1 with
// the default import method and the copy flag. Receipt paths use $CONTROL
// for the scratch directory.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";

const run = promisify(execFile);
const { values } = parseArgs({ options: {
  installer: { type: "string" }, label: { type: "string" }, output: { type: "string" },
  spellings: { type: "boolean", default: false },
} });
if (!values.installer || !values.label || !values.output || !process.env.PYM_SCRATCH)
  throw Error("Use --installer, --label and --output with PYM_SCRATCH set");
const { installation, installerCommand, missingPackages } = await import(pathToFileURL(resolve(values.installer)).href);
const installerDigest = createHash("sha256").update(await readFile(values.installer)).digest("hex");

const top = await mkdtemp(join(process.env.PYM_SCRATCH, `c113-control-${values.label}-`));
const scrub = (text) => String(text).replaceAll(top, "$CONTROL").replaceAll(process.env.HOME ?? "\0", "~");

// The dependency: one package with a declaration file, packed as a tarball
// beside the checkouts (`file:../dep.tgz` names the same file from each).
async function tarball(folder) {
  const source = join(folder, "dep-source", "package");
  await mkdir(source, { recursive: true });
  await writeFile(join(source, "package.json"), JSON.stringify({ name: "dep", version: "1.0.0", types: "index.d.ts" }) + "\n");
  await writeFile(join(source, "index.d.ts"), "export declare function answer(): 42;\n");
  await writeFile(join(source, "index.js"), "export function answer() { return 42; }\n");
  await run("tar", ["-czf", join(folder, "dep.tgz"), "-C", join(folder, "dep-source"), "package"]);
}

async function exec(command, args, options) {
  try {
    const { stdout, stderr } = await run(command, args, { ...options, maxBuffer: 64 << 20 });
    return { code: 0, stdout, stderr };
  } catch (error) {
    if (typeof error.code !== "number") throw error;
    return { code: error.code, stdout: error.stdout, stderr: error.stderr };
  }
}

// The installer's own steps, as scripts/sweep/run.mjs takes them.
async function install(directory, scratch, override) {
  const setup = await installation(directory, scratch);
  if (setup.status) return { status: setup.status, reason: setup.reason };
  const command = await installerCommand(setup, scratch);
  const prefix = setup.prefix ?? [];
  const env = { ...setup.env, ...override?.env };
  const args = override?.args ? override.args(setup.args) : setup.args;
  const probe = await exec(command, [...prefix, "--version"], { cwd: directory, env });
  const version = probe.stdout.trim().replace(/^v(?=\d)/, "");
  const result = await exec(command, [...prefix, ...args], { cwd: directory, env });
  const missing = result.code === 0 ? await missingPackages(directory) : undefined;
  return { version, expected: setup.version, native: Boolean(setup.native), args: args.map(scrub), exitCode: result.code,
    ...(result.code !== 0 && { stderrFirstLine: scrub(result.stderr.split("\n").find((line) => line.trim()) ?? "") }),
    ...(missing && { missing }) };
}

async function files(directory) {
  const real = await realpath(join(directory, "node_modules", "dep"));
  const out = {};
  for (const name of (await readdir(real)).sort()) {
    const path = join(real, name);
    if (!(await lstat(path)).isFile()) continue;
    const info = await stat(path, { bigint: true });
    out[name] = { dev: String(info.dev), ino: String(info.ino), ctimeNs: String(info.ctimeNs), mtimeNs: String(info.mtimeNs),
      nlink: Number(info.nlink), sha256: createHash("sha256").update(await readFile(path)).digest("hex") };
  }
  return { location: scrub(real), out };
}

async function du(path) {
  const result = await exec("du", ["-sk", "--count-links", path], {});
  return result.code === 0 ? Number(result.stdout.split("\t")[0]) : null;
}

async function route(name, { seedLock, ...manifest }, override) {
  const folder = join(top, name);
  await mkdir(folder, { recursive: true });
  await tarball(folder);
  const write = async (directory) => {
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "package.json"), JSON.stringify({ name: "app", private: true,
      ...manifest, devDependencies: { dep: "file:../dep.tgz" } }, null, 2) + "\n");
  };
  // The frozen lockfile comes from a seed install with the same pnpm and its
  // own store; it is the only file copied into the measured checkouts.
  const seed = join(folder, "seed");
  await write(seed);
  await writeFile(join(seed, "pnpm-lock.yaml"), seedLock);
  const seedScratch = join(folder, "seed-scratch");
  const seeded = await install(seed, seedScratch, {
    args: () => ["install", "--no-frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile", "--store-dir", join(seedScratch, "store")],
  });
  if (seeded.exitCode !== 0) return { name, status: "seed-failed", seed: seeded };
  const lock = await readFile(join(seed, "pnpm-lock.yaml"), "utf8");
  const scratch = join(folder, "scratch");
  const one = join(folder, "one");
  const two = join(folder, "two");
  for (const directory of [one, two]) {
    await write(directory);
    await writeFile(join(directory, "pnpm-lock.yaml"), lock);
    if (override?.npmrc) await writeFile(join(directory, ".npmrc"), override.npmrc);
  }
  const first = await install(one, scratch, override);
  if (first.exitCode !== 0) return { name, status: "first-install-failed", first };
  const before = await files(one);
  const second = await install(two, scratch, override);
  if (second.exitCode !== 0) return { name, status: "second-install-failed", first, second };
  const after = await files(one);
  const other = await files(two);
  const changes = {};
  const shared = [];
  for (const [file, was] of Object.entries(before.out)) {
    const now = after.out[file];
    changes[file] = Object.fromEntries(["dev", "ino", "ctimeNs", "mtimeNs", "nlink", "sha256"]
      .filter((key) => was[key] !== now?.[key]).map((key) => [key, [was[key], now?.[key]]]));
    if (other.out[file] && other.out[file].dev === was.dev && other.out[file].ino === was.ino) shared.push(file);
    if (other.out[file]?.sha256 !== was.sha256) changes[file].secondCheckoutBytes = "differ";
  }
  const unchanged = Object.values(changes).every((change) => Object.keys(change).length === 0);
  const storeOf = (args) => args[args.indexOf("--store-dir") + 1];
  return {
    name, status: "measured",
    isolated: unchanged && shared.length === 0 && first.missing.length === 0 && second.missing.length === 0 &&
      first.version === first.expected && second.version === second.expected,
    first, second, sameStore: storeOf(first.args) === storeOf(second.args),
    files: Object.fromEntries(Object.entries(before.out).map(([file, was]) =>
      [file, { linkCount: [was.nlink, after.out[file].nlink], sha256: was.sha256 }])),
    sharedInodes: shared, changes,
    // Disk use, as observations (hard links counted once per path).
    diskKiB: { checkoutOne: await du(join(one, "node_modules")), checkoutTwo: await du(join(two, "node_modules")),
      installCache: await du(join(scratch, "install-cache")) },
  };
}

const lock9 = "lockfileVersion: '9.0'\n";
const corepack = { packageManager: "pnpm@12.25.1", seedLock: lock9 };
const routes = [
  ["pnpm-8.15.9-default", { seedLock: "lockfileVersion: '6.0'\n" }],
  ["pnpm-10.15.1-default", { seedLock: lock9 }],
  ["pnpm-11.20.0-declared", { packageManager: "pnpm@11.20.0", seedLock: lock9 }],
  ["pnpm-12.0.0-native", { packageManager: "pnpm@12.0.0", seedLock: lock9 }],
  ["pnpm-12.25.1-corepack", corepack],
];
const results = [];
for (const [name, manifest] of routes) results.push(await route(name, manifest));

if (values.spellings) {
  const shared = (args) => args.map((arg, i) => args[i - 1] === "--store-dir" ? arg.replace(/pnpm-checkout-stores\/[\da-f]+$/, "pnpm") : arg);
  const sharedCopy = (args) => {
    const sharedArgs = shared(args);
    return [...sharedArgs.slice(0, -2), "--package-import-method=copy", ...sharedArgs.slice(-2)];
  };
  const native = { packageManager: "pnpm@12.0.0", seedLock: lock9 };
  results.push(await route("pnpm-12.0.0-native-shared-store-copy-flag", native,
    { args: sharedCopy }));
  results.push(await route("pnpm-12.0.0-native-shared-store-copy-environment", native,
    { args: shared, env: { npm_config_package_import_method: "copy" } }));
  results.push(await route("pnpm-12.0.0-native-shared-store-copy-npmrc", native,
    { args: shared, npmrc: "package-import-method=copy\n" }));
  results.push(await route("pnpm-12.25.1-corepack-shared-default", corepack,
    { args: shared }));
  results.push(await route("pnpm-12.25.1-corepack-shared-copy", corepack,
    { args: sharedCopy }));
}

await writeFile(values.output, JSON.stringify({
  control: "C-113 two-install metadata control", label: values.label, installerSha256: installerDigest,
  node: process.version, routes: results,
}, null, 2) + "\n");
console.log(results.map((result) => `${result.name}: ${result.status}${result.status === "measured" ? ` isolated=${result.isolated}` : ""}`).join("\n"));
