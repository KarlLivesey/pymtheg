// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, rmdir, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { checkoutStore, installation } from "./install.mjs";
import {
  buildDigest, graphBuildDigestScheme, graphBuildInputs, lineForOffset, linkShares, localBuild, modeLanguage, processFailure,
  requiredGraphBuildFiles, rustToolchainRecord, selectSearchSample, summarizeIndex,
} from "./run.mjs";

test("groups released diagnostics while retaining counts and concrete samples", async () => {
  const fixture = JSON.parse(await readFile(new URL("fixtures/index.json", import.meta.url), "utf8"));
  const index = await summarizeIndex(fixture, async ({ range }) => range ? lineForOffset("01234567890\r\n😀123\nrest", range.start) : null);
  assert.deepEqual(index.fileCounts, { go: 3, rust: 1, typescript: 2 });
  assert.equal(index.failedFileCount, 5);
  assert.equal(index.partialFileCount, 1);
  assert.equal(index.complete, false);
  assert.deepEqual(index.failures[0], {
    language: "go", reason: "Syntax error: found `}`", count: 3, files: ["a.go", "b.go", "c.go"], examples: [
      { file: "a.go", line: 2, message: "syntax error in line 3: found `}`" },
      { file: "b.go", line: 3, message: "syntax error in lines 5–6: found `}`" },
    ],
  });
  assert.equal(index.failures.find(({ language }) => language === null).examples[0].line, null);
  assert.equal(index.failures.find(({ language }) => language === "typescript").reason, "Syntax error: Expression expected.");
  assert.deepEqual(index.errors.resolutionErrors, {
    count: 1, examples: [{ module: "rust", message: "budget exhausted" }],
  });
  assert.deepEqual(index.links.percentages, { resolved: 50, ambiguous: 12.5, unresolved: 37.5 });
  assert.equal(linkShares({ links: 0, ambiguous: 0, unresolved: 0 }).percentages, null);
  assert.throws(() => linkShares({ links: 1, ambiguous: 1, unresolved: 1 }), /Invalid/);
});

test("classifies timeouts and explicit memory errors without guessing the cause of SIGKILL", () => {
  assert.equal(processFailure({ code: 124 }, "").outcome, "wall-limit");
  assert.equal(processFailure({ code: 137 }, "timeout: sending signal KILL to command").outcome, "wall-limit");
  assert.equal(processFailure({ code: 137 }, "Killed").outcome, "crashed");
  assert.equal(processFailure({ code: 134 }, "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory").outcome, "killed-for-memory");
  assert.deepEqual(processFailure({ code: 3 }, "first\n2\n3\n4\n5\n6\n7\n", "Graph error"), {
    outcome: "crashed", code: 3, message: "Graph error", stderrTail: ["2", "3", "4", "5", "6", "7"],
  });
});

test("selects a language match with the released symbol reference", () => {
  const match = { file: "app.ts", id: `symbol:${"a".repeat(64)}` };
  assert.equal(selectSearchSample([{ ...match, file: "app.go" }, { ...match, id: "init" }, match], "typescript"), match);
  assert.equal(selectSearchSample([{ ...match, file: "app.go" }], "typescript"), undefined);
});

test("Turborepo's pnpm 12 pin uses a frozen, script-free install with the supported options", async () => {
  const root = await mkdtemp(join(tmpdir(), "sweep-lockfile-"));
  const manifest = join(root, "package.json");
  const lock = join(root, "pnpm-lock.yaml");
  await writeFile(manifest, JSON.stringify({ packageManager: "pnpm@12.0.0" }));
  await writeFile(lock, "---\nlockfileVersion: '9.0'\n");
  try {
    const install = await installation(root, root);
    assert.equal(install.manager, "pnpm");
    assert.equal(install.version, "12.0.0");
    // C-113: its own content store, never the shared one.
    assert.deepEqual(install.args, ["install", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile",
      "--store-dir", await checkoutStore(join(root, "install-cache"), root)]);
    assert.notEqual(install.args.at(-1), join(root, "install-cache", "pnpm"));
    assert.equal(install.env.npm_config_production, "false");
    await writeFile(lock, "resolution: {tarball: git+https://example.invalid/project.git}\n");
    assert.deepEqual(await installation(root, root), { manager: "pnpm", status: "unsupported", reason: "git-dependency" });
  } finally {
    await unlink(manifest);
    await unlink(lock);
    await rmdir(root);
  }
});

test("C-43: the opt-in Rust mode runs on Rust pins and records the route state without machine paths", () => {
  assert.equal(modeLanguage["rust-toolchain"], "rust");
  const redact = (value) => value.replaceAll("/home/someone", "<home>");
  assert.deepEqual(rustToolchainRecord({ state: "partial", reason: "build script of app did not finish", version: "rust-analyzer 1.98.1",
    configuration: "host", partial: ["build script of app did not finish", "proc macro m was not built"], rustAnalyzer: "/home/someone/.cargo/bin/rust-analyzer",
    upgradedLinks: 0, upgradedSeen: 0, upgradedNoneSeen: 0, confirmedLinks: 0, disagreements: 0, libraryAnswers: 3 }, redact), {
    state: "partial", reason: "build script of app did not finish", version: "rust-analyzer 1.98.1", configuration: "host",
    partialCount: 2, upgradedLinks: 0, upgradedSeen: 0, upgradedNoneSeen: 0, confirmedLinks: 0, disagreements: 0, withheld: undefined, libraryAnswers: 3 });
  const used = rustToolchainRecord({ state: "unavailable", reason: "/home/someone/bin/rust-analyzer does not exist" }, redact);
  assert.equal(used.reason, "<home>/bin/rust-analyzer does not exist");
  assert.equal(JSON.stringify(used).includes("rustAnalyzer"), false);
  assert.throws(() => rustToolchainRecord(undefined, redact), /did not report its state/);
});

test("C-109: --rust-inputs binds one selected Rust pin exactly to an absolute declaration", async () => {
  const { rustInputBindings } = await import("./run.mjs");
  const { mkdtemp: temp, writeFile: write } = await import("node:fs/promises");
  const dir = await temp(join(tmpdir(), "pym-bind-"));
  const file = join(dir, "declaration.json");
  await write(file, "{}");
  const pin = "a".repeat(40);
  const repos = [{ id: "o/r", commit: pin, language: "rust" }];
  const bound = await rustInputBindings([`o/r@${pin}=${file}`], repos, "rust");
  assert.equal(bound.get(`o/r@${pin}`), file);
  assert.match(bound.digest, /^[0-9a-f]{16}$/);
  assert.equal((await rustInputBindings([], repos, undefined)).size, 0);
  await assert.rejects(rustInputBindings([`o/r@${pin}=${file}`], repos, "go"), /needs --rust-toolchain/);
  await assert.rejects(rustInputBindings([`o/r@${"b".repeat(40)}=${file}`], repos, "rust"), /not a selected Rust pin/);
  await assert.rejects(rustInputBindings([`o/r@${pin}=relative.json`], repos, "rust"), /absolute/);
  await assert.rejects(rustInputBindings([`o/r@${pin}=${file}`, `o/r@${pin}=${file}`], repos, "rust"), /bound twice/);
  await write(file, "{ }");
  assert.notEqual((await rustInputBindings([`o/r@${pin}=${file}`], repos, "rust")).digest, bound.digest);
  assert.deepEqual(rustToolchainRecord({ state: "used", cached: true, inputs: { gitlinks: [] } }, String).inputs, { gitlinks: [] });
  assert.equal(rustToolchainRecord({ state: "used" }, String).inputs, undefined);
});

// C-117: a minimal build with every graph runtime input of a packed package.
const goFiles = ["src/graph/languages/go/toolchain/golinks.go", "src/graph/languages/go/stdlib/table.txt.gz"];
const rustFiles = ["src/graph/languages/rust/std/table.txt.gz", "src/graph/languages/rust/std/macros.txt"];
async function graphBuild() {
  const root = await mkdtemp(join(tmpdir(), "pym-build-"));
  const files = { "package.json": JSON.stringify({ name: "pymtheg", version: "0.1.0" }), "package-lock.json": "{}",
    "dist/cli/main.js": "", "grammars/go/tree-sitter-go.wasm": "go", "grammars/rust/tree-sitter-rust.wasm": "rust",
    "readers/go/go-reader.wasm": "go reader",
    [goFiles[0]]: "package main", [goFiles[1]]: "table", [rustFiles[0]]: "rust table", [rustFiles[1]]: "rust macros" };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, dirname(path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

// The directory digest before C-117, which had no scheme marker.
async function earlierBuildDigest(root) {
  const hash = createHash("sha256");
  const capture = async (name) => {
    if ((await stat(join(root, name))).isDirectory()) {
      for (const child of (await readdir(join(root, name))).sort()) await capture(join(name, child));
    } else {
      const bytes = await readFile(join(root, name));
      hash.update(JSON.stringify([name, bytes.length])).update(bytes);
    }
  };
  for (const name of ["package.json", "package-lock.json", "dist", "grammars"]) await capture(name);
  return hash.digest("hex");
}

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const lacks = (kind, ...names) => new RegExp(`^Error: ${kind} lacks graph runtime inputs: ${names.map(escaped).join(", ")}\\. `);

test("C-117: a directory build's digest covers each Go runtime input and names any that are missing", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-scratch-"));
  const complete = await localBuild(scratch, await graphBuild());
  assert.deepEqual(complete.provenance, { package: "pymtheg@0.1.0", source: "local build", sha256: complete.sha256,
    digestScheme: graphBuildDigestScheme, node: process.version });
  // Each Go file on its own, from a fresh complete build.
  for (const input of goFiles) {
    const changed = await graphBuild();
    await writeFile(join(changed, input), "changed");
    assert.notEqual(await buildDigest(changed), complete.sha256, `${input} bytes are part of the identity`);
    const missing = await graphBuild();
    const earlier = await earlierBuildDigest(missing);
    assert.notEqual(complete.sha256, earlier, "an earlier digest never names a new build");
    await rm(join(missing, input));
    assert.equal(await earlierBuildDigest(missing), earlier, `the earlier digest ignored ${input}`);
    await assert.rejects(localBuild(scratch, missing), lacks("Build directory", input));
  }
  // The replay's shape: neither Go file nor the Rust tables.
  const replay = await graphBuild();
  await rm(join(replay, "src"), { recursive: true });
  await assert.rejects(localBuild(scratch, replay), lacks("Build directory", ...goFiles, ...rustFiles));

  // A required input that is a directory, or sits under a file, is missing too.
  const odd = await graphBuild();
  await rm(join(odd, "grammars/rust/tree-sitter-rust.wasm"));
  await mkdir(join(odd, "grammars/rust/tree-sitter-rust.wasm"));
  await rm(join(odd, "src/graph/languages/go/stdlib"), { recursive: true });
  await writeFile(join(odd, "src/graph/languages/go/stdlib"), "");
  await assert.rejects(buildDigest(odd), lacks("Build directory", "grammars/rust/tree-sitter-rust.wasm", goFiles[1]));

  // An unpacked package directory has no lockfile and needs none.
  const installed = await graphBuild();
  await rm(join(installed, "package-lock.json"));
  assert.match(await buildDigest(installed), /^[0-9a-f]{64}$/);

  // The checkout after build:core stays a valid directory build.
  const checkout = new URL("../../", import.meta.url);
  if (await stat(new URL("dist/cli/main.js", checkout)).then(() => true, () => false)) {
    const self = await localBuild(scratch, checkout.pathname);
    assert.equal(self.provenance.digestScheme, graphBuildDigestScheme);
  }
});

test("C-117: links in a directory build stay inside the build", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-scratch-"));
  const plain = await buildDigest(await graphBuild());
  // Confined controls: the build reached through a link, and a link to a directory inside it.
  const real = await graphBuild();
  const alias = join(await mkdtemp(join(tmpdir(), "pym-alias-")), "build");
  await symlink(real, alias);
  const throughAlias = await localBuild(scratch, alias);
  assert.equal(throughAlias.sha256, plain);
  assert.equal(throughAlias.entry, join(await realpath(real), "dist/cli/main.js"));
  const confined = await graphBuild();
  await rename(join(confined, "src"), join(confined, "vendored-src"));
  await symlink(join(confined, "vendored-src"), join(confined, "src"));
  assert.equal(await buildDigest(confined), plain);

  // A parent of the Go inputs, or one of them, linked to another checkout that has them.
  const other = await graphBuild();
  for (const [link, reported] of [["src", goFiles[0]], ["src/graph", goFiles[0]], [goFiles[1], goFiles[1]]]) {
    const build = await graphBuild();
    await rm(join(build, link), { recursive: true });
    await symlink(join(other, link), join(build, link));
    await assert.rejects(localBuild(scratch, build), new RegExp(`^Error: Build path ${escaped(reported)} links outside the build directory$`));
  }
  // A linked grammar directory outside the build, and a directory that links back to its parent.
  const grammars = await graphBuild();
  await rm(join(grammars, "grammars"), { recursive: true });
  await symlink(join(other, "grammars"), join(grammars, "grammars"));
  await assert.rejects(buildDigest(grammars), /Build path grammars\/go\/tree-sitter-go\.wasm links outside the build directory/);
  const loop = await graphBuild();
  await symlink(join(loop, "grammars"), join(loop, "grammars/go/again"));
  await assert.rejects(buildDigest(loop), /Build path grammars\/go\/again links back to a directory that contains it/);

  // A tarball's installed root is held to the same rule.
  const tarball = join(scratch, "linked.tgz");
  await writeFile(tarball, "linked tarball bytes");
  const prefix = join(scratch, "builds", createHash("sha256").update("linked tarball bytes").digest("hex"));
  const unpacked = join(prefix, "node_modules/pymtheg");
  await mkdir(join(prefix, "node_modules"), { recursive: true });
  await writeFile(join(prefix, "package-lock.json"), "{}");
  await cp(await graphBuild(), unpacked, { recursive: true });
  await rm(join(unpacked, "src"), { recursive: true });
  await symlink(join(other, "src"), join(unpacked, "src"));
  await assert.rejects(localBuild(scratch, tarball), /Build path src\/graph\/languages\/go\/toolchain\/golinks\.go links outside/);
});

test("C-117: directory and tarball builds reject relocated compiled modules", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-scratch-"));
  const build = await graphBuild();
  const alias = join(build, "dist", "cli", "probe.mjs");
  const alternate = join(build, "alternate");
  await mkdir(join(alternate, "cli"), { recursive: true });
  await writeFile(join(alternate, "table.txt"), "alternate");
  await writeFile(join(alternate, "cli", "probe.mjs"),
    'import { readFileSync } from "node:fs"; export default readFileSync(new URL("../table.txt", import.meta.url), "utf8");');
  await symlink(join(alternate, "cli", "probe.mjs"), alias);
  assert.equal((await import(pathToFileURL(alias))).default, "alternate");
  await assert.rejects(localBuild(scratch, build), /Compiled build path dist\/cli\/probe\.mjs must not be a symbolic link/);

  const tarball = join(scratch, "relocated.tgz");
  await writeFile(tarball, "relocated tarball bytes");
  const hash = createHash("sha256").update("relocated tarball bytes").digest("hex");
  const prefix = join(scratch, "builds", hash);
  await mkdir(join(prefix, "node_modules"), { recursive: true });
  await writeFile(join(prefix, "package-lock.json"), "{}");
  const installed = join(prefix, "node_modules", "pymtheg");
  await cp(await graphBuild(), installed, { recursive: true });
  await rename(join(installed, "dist"), join(installed, "relocated"));
  await symlink("relocated", join(installed, "dist"));
  await assert.rejects(localBuild(scratch, tarball), /Compiled build path dist must not be a symbolic link/);
});

test("C-117: a local tarball keeps its file digest and its installed root needs the same inputs", async () => {
  const scratch = await mkdtemp(join(tmpdir(), "pym-scratch-"));
  const tarball = join(scratch, "candidate.tgz");
  await writeFile(tarball, "tarball bytes");
  const sha256 = createHash("sha256").update("tarball bytes").digest("hex");
  // A prepared prefix stands in for the offline install, which localBuild then reuses.
  const prefix = join(scratch, "builds", sha256);
  const unpacked = join(prefix, "node_modules/pymtheg");
  await mkdir(join(prefix, "node_modules"), { recursive: true });
  await writeFile(join(prefix, "package-lock.json"), "{}");
  await cp(await graphBuild(), unpacked, { recursive: true });
  const packed = await localBuild(scratch, tarball);
  assert.deepEqual(packed.provenance, { package: "pymtheg@0.1.0", source: "local tarball", sha256, node: process.version });
  await rm(join(unpacked, goFiles[1]));
  await assert.rejects(localBuild(scratch, tarball), lacks("Installed tarball", goFiles[1]));
});

// C-117: package files that source code reads from its compiled location
// (dist/<path>.js) outside dist/. Each must be a build digest input, or be
// one of these current non-graph reads by exactly this caller.
const nonGraphReads = {
  "mcp/server.ts": ["docs/agent-workflow.md", "docs/code-guide.md", "docs/grammar.md", "docs/plan-guide.md"],
  "project/doctor.ts": ["dist-web/index.html"],
  "studio/recovery.ts": ["docs/report.schema.json"],
  "studio/server-design.ts": ["docs/report.schema.json"],
  "studio/server.ts": ["dist-web/"],
};
function uncoveredPackageReads(sources) {
  const reads = [];
  for (const { path, text } of sources) {
    for (const [, literal] of text.matchAll(/new URL\(\s*"((?:\.\.\/)+[^"]+)",\s*import\.meta\.url/g)) {
      const packagePath = new URL(literal, `file:///package/dist/${path}`).pathname.slice("/package/".length);
      // The package's root (own-files.ts): the files under it are named below.
      if (packagePath && !packagePath.startsWith("dist/")) reads.push({ caller: path, packagePath });
    }
    for (const [, packagePath] of text.matchAll(/"((?:grammars|readers|src\/graph\/languages)\/[^"]+\.\w+)"/g)) reads.push({ caller: path, packagePath });
  }
  const covered = ({ caller, packagePath }) => nonGraphReads[caller]?.includes(packagePath) ||
    graphBuildInputs.some((input) => packagePath === input || packagePath.startsWith(`${input}/`));
  return { reads, uncovered: reads.filter((read) => !covered(read)).map(({ caller, packagePath }) => `${caller} -> ${packagePath}`) };
}

test("C-117: every package file the graph code reads from its own location is a shipped digest input", async () => {
  const checkout = new URL("../../", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("package.json", checkout), "utf8"));
  const shipped = manifest.files.map((entry) => new RegExp(
    `^${entry.replace(/[.+]/g, "\\$&").replace(/\*/g, "[^/]+")}${entry.endsWith("/") ? "" : "$"}`));
  for (const path of requiredGraphBuildFiles.filter((path) => path !== "package.json")) {
    assert.ok(shipped.some((pattern) => pattern.test(path)), `${path} is shipped`);
  }
  assert.ok(!graphBuildInputs.some((path) => path.startsWith("dist-web")), "Studio assets are not graph inputs");

  const paths = (await readdir(new URL("src/", checkout), { recursive: true }))
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts") && !path.endsWith(".d.ts"));
  const sources = await Promise.all(paths.map(async (path) => ({ path, text: await readFile(new URL(`src/${path}`, checkout), "utf8") })));
  const { reads, uncovered } = uncoveredPackageReads(sources);
  assert.deepEqual(uncovered, []);
  for (const path of requiredGraphBuildFiles.filter((path) => /^(?:src|grammars|readers)\//.test(path))) {
    assert.ok(reads.some(({ packagePath }) => packagePath === path), `${path} is read by the source`);
  }
  for (const [caller, exempt] of Object.entries(nonGraphReads)) {
    for (const path of exempt) assert.ok(reads.some((read) => read.caller === caller && read.packagePath === path), `${caller} still reads ${path}`);
  }

  // A graph module, or any new caller, reading an exempt file is rejected.
  const read = (path, literal) => ({ path, text: `const x = new URL(\n  "${literal}",\n  import.meta.url,\n);` });
  assert.deepEqual(uncoveredPackageReads([
    read("graph/report.ts", "../../docs/report.schema.json"),
    read("graph/languages/go/extra.ts", "../../../../docs/grammar.md"),
    read("cli/new.ts", "../../dist-web/index.html"),
    read("mcp/server.ts", "../../docs/grammar.md"),
    read("graph/languages/go/stdlib.ts", "../../../../src/graph/languages/go/stdlib/table.txt.gz"),
  ]).uncovered, ["graph/report.ts -> docs/report.schema.json", "graph/languages/go/extra.ts -> docs/grammar.md", "cli/new.ts -> dist-web/index.html"]);
});
