// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkoutStore, installation } from "./install.mjs";
import { lineForOffset, linkShares, modeLanguage, processFailure, rustToolchainRecord, selectSearchSample, summarizeIndex } from "./run.mjs";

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

test("a directory build's identity covers the graph runtime inputs outside dist", async () => {
  const { buildDigest, graphBuildDigestScheme, graphBuildInputs, localBuild, requiredGraphBuildFiles } = await import("./run.mjs");
  const { createHash } = await import("node:crypto");
  const { mkdir, readdir, rm, stat } = await import("node:fs/promises");
  const dirname = (path) => path.slice(0, path.lastIndexOf("/"));
  const make = async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-build-"));
    const files = { "package.json": JSON.stringify({ name: "pymtheg", version: "0.1.0" }), "package-lock.json": "{}",
      "dist/cli/main.js": "", "grammars/go/tree-sitter-go.wasm": "go", "grammars/rust/tree-sitter-rust.wasm": "rust",
      "src/graph/languages/go/toolchain/golinks.go": "package main", "src/graph/languages/go/stdlib/table.txt.gz": "table" };
    for (const [path, text] of Object.entries(files)) {
      if (path.includes("/")) await mkdir(join(root, dirname(path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    return root;
  };
  // The earlier digest, as recorded before the scheme marker existed.
  const legacy = async (root) => {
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
  };
  const root = await make();
  const scratch = await mkdtemp(join(tmpdir(), "pym-scratch-"));
  const complete = await localBuild(scratch, root);
  assert.equal(complete.sha256, await buildDigest(root));
  assert.deepEqual(complete.provenance, { package: "pymtheg@0.1.0", source: "local build", sha256: complete.sha256,
    digestScheme: graphBuildDigestScheme, node: process.version });
  // No old directory digest can name a new build: the scheme and the Go files are hashed.
  const before = await legacy(root);
  assert.notEqual(complete.sha256, before);
  for (const input of ["src/graph/languages/go/toolchain/golinks.go", "src/graph/languages/go/stdlib/table.txt.gz"]) {
    await writeFile(join(root, input), "changed");
    assert.notEqual(await buildDigest(root), complete.sha256, `${input} bytes are part of the identity`);
  }
  // The reproduced gap: without the Go inputs the old digest is unchanged, the new check fails by name.
  await rm(join(root, "src"), { recursive: true });
  assert.equal(await legacy(root), before);
  await assert.rejects(localBuild(scratch, root),
    /Build directory lacks graph runtime inputs: src\/graph\/languages\/go\/toolchain\/golinks\.go, src\/graph\/languages\/go\/stdlib\/table\.txt\.gz\./);
  // A required input that is a directory, or under a file, is still missing.
  const odd = await make();
  await rm(join(odd, "grammars/rust/tree-sitter-rust.wasm"));
  await mkdir(join(odd, "grammars/rust/tree-sitter-rust.wasm"));
  await rm(join(odd, "src/graph/languages/go/stdlib"), { recursive: true });
  await writeFile(join(odd, "src/graph/languages/go/stdlib"), "");
  await assert.rejects(buildDigest(odd), /lacks graph runtime inputs: grammars\/rust\/tree-sitter-rust\.wasm, src\/graph\/languages\/go\/stdlib\/table\.txt\.gz\./);
  // The lockfile stays optional (an installed package has none); Studio assets are never needed.
  const installed = await make();
  await rm(join(installed, "package-lock.json"));
  assert.match(await buildDigest(installed), /^[0-9a-f]{64}$/);

  // A tarball's digest is its bytes; its installed root must still hold the inputs.
  const tarball = join(scratch, "candidate.tgz");
  await writeFile(tarball, "tarball bytes");
  const sha256 = createHash("sha256").update("tarball bytes").digest("hex");
  const prefix = join(scratch, "builds", sha256);
  const unpacked = join(prefix, "node_modules/pymtheg");
  await mkdir(join(prefix, "node_modules"), { recursive: true });
  await writeFile(join(prefix, "package-lock.json"), "{}");
  const { cp } = await import("node:fs/promises");
  await cp(await make(), unpacked, { recursive: true });
  const packed = await localBuild(scratch, tarball);
  assert.deepEqual(packed.provenance, { package: "pymtheg@0.1.0", source: "local tarball", sha256, node: process.version });
  await rm(join(unpacked, "src/graph/languages/go/stdlib/table.txt.gz"));
  await assert.rejects(localBuild(scratch, tarball), /Installed tarball lacks graph runtime inputs: src\/graph\/languages\/go\/stdlib\/table\.txt\.gz\./);

  // Every required input is shipped by the package's `files` list.
  const checkout = new URL("../../", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("package.json", checkout), "utf8"));
  const shipped = manifest.files.map((entry) => new RegExp(`^${entry.replace(/[.+]/g, "\\$&").replace(/\*/g, "[^/]+")}${entry.endsWith("/") ? "" : "$"}`));
  for (const path of requiredGraphBuildFiles.filter((path) => path !== "package.json")) {
    assert.ok(shipped.some((pattern) => pattern.test(path)), `${path} is shipped`);
  }
  assert.ok(!graphBuildInputs.some((path) => path.startsWith("dist-web")), "Studio assets are not graph inputs");

  // Every package file the compiled code locates from its own URL lies in
  // dist/, in the digest inputs, or in a named non-graph part (MCP docs, Studio).
  const notGraph = [/^docs\/[\w.-]+\.(?:md|json)$/, /^dist-web\//];
  const covered = (path) => graphBuildInputs.some((input) => path === input || path.startsWith(`${input}/`));
  const sources = (await readdir(new URL("src/", checkout), { recursive: true }))
    .filter((path) => path.endsWith(".ts") && !path.endsWith(".test.ts") && !path.endsWith(".d.ts"));
  const references = [];
  for (const path of sources) {
    const text = await readFile(new URL(`src/${path}`, checkout), "utf8");
    for (const [, literal] of text.matchAll(/new URL\(\s*"((?:\.\.\/)+[^"]+)",\s*import\.meta\.url/g)) {
      const packagePath = new URL(literal, `file:///package/dist/${path}`).pathname.slice("/package/".length);
      if (packagePath.startsWith("dist/")) continue;
      references.push(packagePath);
      assert.ok(covered(packagePath) || (!packagePath.startsWith("src/graph/") && notGraph.some((pattern) => pattern.test(packagePath))),
        `src/${path} reads ${packagePath}, which the build digest does not cover`);
    }
  }
  for (const path of requiredGraphBuildFiles.filter((path) => path.startsWith("src/") || path.startsWith("grammars/"))) {
    assert.ok(references.includes(path), `${path} is read by the graph runtime`);
  }

  // The checkout after build:core remains a valid directory build.
  if (await stat(new URL("dist/cli/main.js", checkout)).then(() => true, () => false)) {
    const self = await localBuild(scratch, new URL(".", checkout).pathname);
    assert.equal(self.provenance.source, "local build");
    assert.equal(self.provenance.digestScheme, graphBuildDigestScheme);
  }
});
