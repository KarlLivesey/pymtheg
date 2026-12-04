// SPDX-License-Identifier: MIT
// C-113 Effect overlap replay. Two fresh checkouts of the fixed Effect pin
// are installed through this branch's sweep installer, sharing one sweep
// scratch folder. The frozen build indexes the first checkout; the second
// installation starts when the cold index reports the start of its
// TypeScript analysis. Afterwards the warm index must reuse every file with
// no stale declaration context, and the first checkout's installed files
// must have kept their inode, ctime, mtime, link count and bytes.
//
//   node evidence/c-113/effect-overlap.mjs --build <built package directory>
//     --output <receipt.json>
//
// Runs on the dev server under PYM_SCRATCH with Node's default heap. Paths in
// the receipt are relative to the replay's own folder.
import "../../scripts/isolated-home.mjs";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { installation, installerCommand, missingPackages } from "../../scripts/sweep/install.mjs";

const execute = promisify(execFile);
const { values } = parseArgs({ options: { build: { type: "string" }, output: { type: "string" } } });
if (!values.build || !values.output || !process.env.PYM_SCRATCH) throw Error("Use --build and --output with PYM_SCRATCH set");

const expectedBuild = "74ca839f1588696924bb510f3f66bd33babfbabf2a40bae8f853beb823c4e381";
const pin = { id: "effect-ts/effect", url: "https://github.com/effect-ts/effect.git", commit: "4d6ba15caf0df09d5b8c4f23e5b745f80e94baa4" };
const declarations = [
  "ai-docs/node_modules/hono/dist/types/index.d.ts",
  "node_modules/@types/node/index.d.ts",
  "packages/atom/react/node_modules/@types/react/index.d.ts",
  "packages/atom/react/node_modules/@types/react/jsx-runtime.d.ts",
  "packages/atom/vue/node_modules/vue/dist/vue.d.mts",
  "packages/effect/node_modules/@types/node/index.d.ts",
  "packages/platform/node-shared/node_modules/@types/ws/index.d.mts",
  "packages/platform/node/node_modules/undici/index.d.ts",
];

// The sweep's build digest (scripts/sweep/run.mjs), read-only.
async function buildDigest(path) {
  const hash = createHash("sha256");
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  async function capture(name) {
    const file = join(path, name);
    if ((await lstat(file)).isDirectory()) {
      for (const child of (await readdir(file)).sort(compare)) await capture(join(name, child));
    } else {
      const bytes = await readFile(file);
      hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    }
  }
  for (const name of ["package.json", "package-lock.json", "dist", "grammars"])
    if (await lstat(join(path, name)).then(() => true, () => false)) await capture(name);
  return hash.digest("hex");
}

const digest = await buildDigest(values.build);
if (digest !== expectedBuild) throw Error(`Build digest ${digest} is not the retained C-99 build`);
const entry = join(values.build, "dist/cli/main.js");
const work = await mkdtemp(join(process.env.PYM_SCRATCH, "c113-effect-"));
const scrub = (text) => String(text).replaceAll(work, "$WORK").replaceAll(process.env.HOME ?? "\0", "~");
const environment = { ...process.env, LC_ALL: "C.UTF-8" };
delete environment.NODE_OPTIONS; // Node's default heap, as the sweep measures.
const gitEnvironment = { ...environment, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0",
  GIT_ALLOW_PROTOCOL: "https", GIT_TERMINAL_PROMPT: "0" };
const events = [];
const note = (event) => events.push(event);

async function checkout(name) {
  const root = join(work, name);
  await mkdir(root);
  const git = (...args) => execute("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, env: gitEnvironment, maxBuffer: 64 << 20 });
  await git("init", "--template=", "--quiet");
  await git("fetch", "--depth", "1", "--no-tags", "--no-recurse-submodules", pin.url, pin.commit);
  await git("checkout", "--quiet", "--detach", "FETCH_HEAD");
  const head = (await git("rev-parse", "--verify", "HEAD")).stdout.trim();
  if (head !== pin.commit) throw Error("Checkout does not match the pin");
  return root;
}

function child(command, args, cwd, env, log, onLine) {
  return new Promise((accept, reject) => {
    const proc = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    const out = createWriteStream(`${log}.out`);
    const err = createWriteStream(`${log}.err`);
    proc.stdout.pipe(out);
    let pending = "";
    proc.stderr.on("data", (chunk) => {
      err.write(chunk);
      if (!onLine) return;
      pending += chunk.toString("utf8");
      const lines = pending.split("\n");
      pending = lines.pop();
      for (const line of lines) onLine(line);
    });
    proc.once("error", reject);
    proc.once("close", (code, signal) => {
      out.end();
      err.end();
      accept({ code, signal });
    });
  });
}

async function install(root, label) {
  const setup = await installation(root, work);
  if (setup.status) throw Error(`Installer declined: ${setup.reason}`);
  const command = await installerCommand(setup, work);
  const prefix = setup.prefix ?? [];
  const probe = await execute(command, [...prefix, "--version"], { cwd: root, env: setup.env });
  const version = probe.stdout.trim().replace(/^v(?=\d)/, "");
  note(`${label}-started`);
  const result = await child(command, [...prefix, ...setup.args], root, setup.env, join(work, label));
  note(`${label}-exited`);
  const missing = result.code === 0 ? await missingPackages(root) : undefined;
  return { version, expected: setup.version, args: setup.args.map(scrub), exitCode: result.code, missingCount: missing?.length };
}

// Every regular file under every node_modules directory of a checkout,
// without following links: inode, ctime, mtime and link count.
async function installedMetadata(root) {
  const found = new Map();
  async function walk(path, inside) {
    let entries;
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of entries) {
      const child = join(path, item.name);
      if (item.isDirectory()) {
        if (item.name === ".git" || item.name === ".pymtheg") continue;
        await walk(child, inside || item.name === "node_modules");
      } else if (inside && item.isFile()) {
        const info = await lstat(child, { bigint: true });
        found.set(child, `${info.dev}:${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.nlink}`);
      }
    }
  }
  await walk(root, false);
  return found;
}

async function declarationState(root) {
  const out = {};
  for (const path of declarations) {
    const info = await stat(join(root, path), { bigint: true });
    out[path] = { dev: String(info.dev), ino: String(info.ino), ctimeNs: String(info.ctimeNs), mtimeNs: String(info.mtimeNs),
      nlink: Number(info.nlink), sha256: createHash("sha256").update(await readFile(join(root, path))).digest("hex") };
  }
  return out;
}

const cli = (root, label, args, onLine) => child("unshare",
  ["--user", "--map-root-user", "--net", "--", process.execPath, entry, ...args], root, environment, join(work, label), onLine);

const summary = async (label, result) => {
  const body = JSON.parse(await readFile(join(work, `${label}.out`), "utf8"));
  const report = body.sync?.report ?? {};
  return { exit: result.code, status: body.status, complete: body.sync?.complete, captured: report.claimed,
    unchanged: report.unchanged, analyzed: report.analyzed, staleFiles: body.staleFiles?.length,
    warnings: body.warnings?.length, failed: body.counts?.failed, partial: body.counts?.partial,
    files: body.counts?.files, links: body.counts?.links };
};

const one = await checkout("one");
const two = await checkout("two");
const firstInstall = await install(one, "first-install");
if (firstInstall.exitCode !== 0 || firstInstall.missingCount !== 0) throw Error("First installation failed");
const init = await cli(one, "init", ["init", ".", "--name", pin.id, "--format", "json"]);
if (init.code !== 0 && init.code !== 2) throw Error(`init exited ${init.code}`);

let overlap;
let marker;
const cold = cli(one, "cold", ["graph", "index", "--root", ".", "--json"], (line) => {
  if (overlap || !/^graph analyze typescript: 0\/[1-9]\d*$/.test(line.trim())) return;
  marker = line.trim();
  note("cold-typescript-analysis-marker");
  overlap = (async () => {
    const metadata = await installedMetadata(one);
    const before = await declarationState(one);
    const result = await install(two, "overlap-install");
    return { result, metadata, before, after: await declarationState(one), metadataAfter: await installedMetadata(one),
      other: await declarationState(two) };
  })();
});
const coldResult = await cold;
note("cold-exited");
if (!overlap) throw Error("The cold index never reported its TypeScript analysis marker");
const second = await overlap;
const warmResult = await cli(one, "warm", ["graph", "index", "--root", ".", "--json"]);

let changedFiles = 0;
for (const [path, was] of second.metadata) if (second.metadataAfter.get(path) !== was) changedFiles++;
const declarationsReport = Object.fromEntries(declarations.map((path) => {
  const was = second.before[path];
  const now = second.after[path];
  const other = second.other[path];
  return [path, { inodeShared: other.dev === was.dev && other.ino === was.ino, ctimeUnchanged: now.ctimeNs === was.ctimeNs,
    mtimeUnchanged: now.mtimeNs === was.mtimeNs, inodeUnchanged: now.ino === was.ino, linkCount: [was.nlink, now.nlink],
    sameBytes: now.sha256 === was.sha256 && other.sha256 === was.sha256, sha256: was.sha256 }];
}));
const du = async (path) => Number((await execute("du", ["-sk", "--count-links", path])).stdout.split("\t")[0]);
const receipt = {
  replay: "C-113 Effect overlap replay",
  release: { source: "local build", sha256: digest, node: process.version },
  pin: pin.commit,
  installerSha256: createHash("sha256").update(await readFile(new URL("../../scripts/sweep/install.mjs", import.meta.url))).digest("hex"),
  firstInstall, overlapInstall: second.result,
  sameStore: firstInstall.args.at(-1) === second.result.args.at(-1),
  marker, events,
  overlapInstallFinishedBeforeColdExit: events.indexOf("overlap-install-exited") < events.indexOf("cold-exited"),
  firstCheckoutInstalledFiles: { checked: second.metadata.size, changedByOverlapInstall: changedFiles },
  declarations: declarationsReport,
  cold: await summary("cold", coldResult),
  warm: await summary("warm", warmResult),
  diskKiB: { checkoutOneNodeModules: await du(join(one, "node_modules")), sharedStore: await du(join(work, "install-cache", "pnpm")) },
};
await writeFile(values.output, scrub(JSON.stringify(receipt, null, 2)) + "\n");
console.log(JSON.stringify({ cold: receipt.cold, warm: receipt.warm, overlap: receipt.overlapInstallFinishedBeforeColdExit,
  changed: changedFiles, checked: second.metadata.size }));
