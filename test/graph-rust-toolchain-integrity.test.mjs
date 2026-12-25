// SPDX-License-Identifier: MIT
// Rust toolchain trust and cache: tools inside the checkout are never run, and a
// warm index reuses only a verified compiler cache.
import "./isolated-config.ts";
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test as nodeTest } from "node:test";
import { promisify } from "node:util";
import { installation } from "../dist/graph/languages/rust/toolchain.js";

const run = promisify(execFile);
// The tests share nothing process-wide (each passes its tools' PATH to the
// code or child it runs), so they run at once.
const cases = [];
const test = (...args) => cases.push(args);

async function scratch(use) {
  const dir = await mkdtemp(join(tmpdir(), "pym-rust-integrity-"));
  try {
    await use(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function tools(dir) {
  mkdirSync(dir, { recursive: true });
  const marker = join(dir, "spawned");
  const sysroot = join(dir, "sysroot");
  mkdirSync(join(sysroot, "lib/rustlib/src/rust/library"), { recursive: true });
  for (const name of ["rust-analyzer", "cargo", "rustc"]) {
    const file = join(dir, name);
    writeFileSync(
      file,
      `#!${process.execPath}\nconst fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(marker)}, ${JSON.stringify(name + "\n")});
console.log(process.argv[2] === '--print' ? ${JSON.stringify(sysroot)} :
${JSON.stringify(name === "rustc" ? "host: fake-host\nrelease: 1.0" : name + " 1.0")});\n`,
    );
    chmodSync(file, 0o755);
  }
  return { PATH: dir, HOME: dir };
}

test("an analyzer inside the checkout is rejected before anything is spawned", async () => {
  for (const mode of [
    "direct",
    "directory-symlink",
    "file-symlink",
    "explicit",
  ]) {
    await scratch(async (dir) => {
      const root = join(dir, "project");
      const bin = join(root, "bin");
      const env = tools(bin);
      if (mode === "directory-symlink") {
        symlinkSync(bin, join(dir, "alias"));
        env.PATH = join(dir, "alias");
      } else if (mode === "file-symlink") {
        const outside = join(dir, "outside");
        tools(outside);
        await rm(join(outside, "rust-analyzer"));
        symlinkSync(join(bin, "rust-analyzer"), join(outside, "rust-analyzer"));
        env.PATH = outside;
      }
      const result = await installation(
        mode === "explicit" ? join(bin, "rust-analyzer") : true,
        env,
        join(dir, "work"),
        { root, checkout: root },
      );
      assert.match(result.unavailable, /is a program of this repository/);
      assert.equal(existsSync(join(bin, "spawned")), false);
      assert.equal(existsSync(join(dir, "outside", "spawned")), false);
    });
  }
});

test("tools outside the checkout are used with their PATH spelling", async () => {
  await scratch(async (dir) => {
    const root = join(dir, "project");
    mkdirSync(root);
    const env = tools(join(dir, "tools"));
    const alias = join(dir, "alias");
    symlinkSync(env.PATH, alias);
    const result = await installation(
      true,
      { ...env, PATH: alias },
      join(dir, "work"),
      { root, checkout: root },
    );
    assert.equal(result.analyzer, join(alias, "rust-analyzer"));
    assert.equal(result.unavailable, undefined);
    assert.equal(
      readFileSync(join(env.PATH, "spawned"), "utf8")
        .split("\n")
        .filter(Boolean).length,
      4,
    );
  });
});

test("default indexing and queries never spawn tools from inside the checkout", async () => {
  await scratch(async (dir) => {
    const root = join(dir, "project");
    const env = tools(join(root, "bin"));
    writeFileSync(
      join(root, "Cargo.toml"),
      '[package]\nname = "sample"\nversion = "0.1.0"\n',
    );
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/lib.rs"), "pub fn sample() {}\n");
    const { initializeWorkspace } = await import(
      "../dist/project/workspace.js"
    );
    await initializeWorkspace(root, undefined, { trust: "trusted" });
    // The CLI with the checkout's tools first on its PATH (this child's
    // only), as a user's shell would have them.
    for (const command of ["index", "search", "search"]) {
      const { stdout } = await run(
        process.execPath,
        [
          resolve("dist/cli/main.js"),
          "graph",
          command,
          ...(command === "search" ? ["sample"] : []),
          "--root",
          root,
          "--json",
        ],
        { env: { ...process.env, PATH: env.PATH } },
      );
      const answer = JSON.parse(stdout);
      assert.equal(answer.toolchain.rust.state, "unavailable");
      assert.match(
        answer.toolchain.rust.reason,
        /is a program of this repository/,
      );
      assert.equal(existsSync(join(env.PATH, "spawned")), false);
    }
  });
});

const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

const haveTools = ["rustc", "cargo", "rust-analyzer"].every(
  (tool) => spawnSync(tool, ["--version"], { stdio: "ignore" }).status === 0,
);
test(
  "with real tools: a warm index reuses only the verified graph and exact compiler cache",
  { skip: !haveTools },
  async () => {
    // This file's own Cargo cache (isolated-config.ts): the only test here
    // that runs real tools.
    await scratch(async (root) => {
      const { executeGraph } = await import("../dist/graph/commands.js");
      const { initializeWorkspace } = await import(
        "../dist/project/workspace.js"
      );
      const { toolchainWorkDirectory } = await import(
        "../dist/project/local-trust.js"
      );
      writeFileSync(
        join(root, "Cargo.toml"),
        '[package]\nname = "sample"\nversion = "0.1.0"\nedition = "2021"\n',
      );
      mkdirSync(join(root, "src"));
      writeFileSync(
        join(root, "src/lib.rs"),
        "pub fn sample() { helper() }\nfn helper() {}\n",
      );
      await initializeWorkspace(root, undefined, { trust: "trusted" });
      const index = () => executeGraph({ command: "index", root });
      const cold = await index();
      assert.equal(cold.status, "ok");
      assert.equal(cold.toolchain.rust.state, "used");
      assert.equal(cold.toolchain.rust.cached, false);
      assert.match(cold.toolchain.rust.cacheIdentity, /^[a-f0-9]{64}$/);
      const graph = join(root, ".pymtheg/rebuildable/code-graph.sqlite");
      const graphBefore = digest(readFileSync(graph));
      const warm = await index();
      assert.equal(warm.status, "ok");
      assert.equal(warm.sync.report.analyzed, 0);
      assert.equal(warm.sync.report.unchanged, 1);
      assert.equal(warm.toolchain.rust.cached, true);
      assert.deepEqual(warm.counts, cold.counts);
      assert.equal(digest(readFileSync(graph)), graphBefore);

      const cache = join(toolchainWorkDirectory(root), "rust");
      const cacheRecords = readdirSync(cache).filter((name) =>
        /^scip-.*\.json$/.test(name),
      );
      assert.equal(cacheRecords.length, 1);
      const record = join(cache, cacheRecords[0]);
      appendFileSync(record, "\n");
      const rebuilt = await index();
      assert.equal(rebuilt.status, "ok");
      assert.equal(rebuilt.toolchain.rust.cached, true);
      assert.notEqual(
        rebuilt.toolchain.rust.cacheIdentity,
        cold.toolchain.rust.cacheIdentity,
      );
      assert.equal(rebuilt.sync.report.analyzed, 1);
      assert.deepEqual(rebuilt.counts, cold.counts);

      await rm(record.replace(/\.json$/, ".scip"));
      const stale = await index();
      assert.equal(stale.status, "ok");
      assert.equal(stale.toolchain.rust.state, "stale");
      assert.equal(stale.sync.report.analyzed, 1);
      const refreshed = await index();
      assert.equal(refreshed.status, "ok");
      assert.equal(refreshed.toolchain.rust.state, "used");
      assert.equal(refreshed.toolchain.rust.cached, false);
      assert.equal(refreshed.sync.report.analyzed, 1);
      assert.deepEqual(refreshed.counts, cold.counts);
    });
  },
);

describe("Rust toolchain integrity", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
