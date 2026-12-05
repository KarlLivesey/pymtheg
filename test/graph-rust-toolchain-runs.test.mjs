// SPDX-License-Identifier: MIT
import "./isolated-config.mjs";
// C-43: the Rust toolchain route's runs with a controlled fake toolchain:
// reuse and re-runs, cancellation, the run limit, warm equals cold, and
// declared inputs (C-109). No test asserts a time.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { executeGraph } from "../dist/graph/commands.js";
import { openSqliteGraphStore } from "../dist/graph/index.js";
import { setRunControls } from "../dist/graph/languages/rust/toolchain-route.js";
import { systemClock } from "../dist/backends/process.js";
import { storagePath } from "../dist/storage/local.js";
import { controlledClock } from "./controlled-clock.mjs";
import {
  GATES,
  environment,
  fakeToolchain,
  gateScip,
  index,
  metadata,
  ready,
  runs,
  sameRows,
  scratch,
  treeHash,
  withTrustedTools,
  writeProject,
} from "./rust-toolchain-harness.mjs";
import * as graphStore from "../dist/graph/store.js";

test("cache: unchanged inputs reuse the index; an edit to a Rust file, a manifest or another project file runs rust-analyzer again", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const env = { environment: environment(tools) };
    const first = await index(project, root, env);
    assert.equal(first.state.cached, false);
    const second = await index(project, root, env);
    assert.equal(second.state.cached, true);
    assert.equal(second.state.key, first.state.key);
    assert.equal(runs(tools), 1);
    assert.deepEqual(
      second.links.map((l) => [l.id, l.resolution, l.targetId]),
      first.links.map((l) => [l.id, l.resolution, l.targetId]),
    );
    writeFileSync(
      join(project, "src/a.rs"),
      GATES["src/a.rs"] + "\npub fn more() {}\n",
    );
    const edited = await index(project, root, env);
    assert.equal(edited.state.cached, false);
    assert.equal(runs(tools), 2);
    writeFileSync(join(project, "data.txt"), "include_str! input");
    await index(project, root, env);
    assert.equal(runs(tools), 3);
    writeFileSync(
      join(project, "Cargo.toml"),
      GATES["Cargo.toml"] + "\n[features]\nextra = []\n",
    );
    await index(project, root, env);
    assert.equal(runs(tools), 4);
  });
});

test("cancellation: aborting the index ends a rust-analyzer that never finishes and leaves nothing running", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    // Exit handshake: the hanging fake holds the write end of this FIFO
    // open; when it dies, by any signal, the reader below sees its end.
    const alive = join(root, "alive.fifo");
    execFileSync("mkfifo", [alive]);
    const gone = new Promise((resolve, reject) => {
      const stream = createReadStream(alive);
      stream.on("data", () => {});
      stream.on("end", resolve);
      stream.on("error", reject);
    });
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      hang: true,
      alive,
    });
    const controller = new AbortController();
    const indexing = index(project, root, {
      environment: environment(tools),
      signal: controller.signal,
    });
    // Readiness handshake: the fake writes its pid once it is running.
    await ready(tools.ready, indexing);
    controller.abort();
    const dump = await indexing;
    assert.deepEqual(
      dump.report.analysisErrors.map((e) => e.message),
      ["Indexing was cancelled"],
    );
    // The kill is asynchronous: the FIFO's end is the process's exit.
    await gone;
    assert.deepEqual(
      readdirSync(join(root, "toolchain", "rust")).filter((n) =>
        n.startsWith("run-"),
      ),
      [],
    );
  });
});

test("the run limit: a hang past the limit (a controlled clock) makes the route unavailable, not stuck", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
      hang: true,
    });
    const clock = controlledClock();
    const LIMIT = 123456;
    // Only the run limit is controlled; other timers keep the system clock.
    const real = {
      schedule: (cb, ms) =>
        ms === LIMIT ? clock.schedule(cb, ms) : systemClock.schedule(cb, ms),
      cancel: (h) =>
        typeof h === "number" ? clock.cancel(h) : systemClock.cancel(h),
    };
    setRunControls({ clock: real, limitMs: LIMIT });
    try {
      const indexing = index(project, root, {
        environment: environment(tools),
      });
      await ready(tools.ready, indexing);
      assert.equal(clock.fireNext(), LIMIT);
      const dump = await indexing;
      assert.equal(dump.state.state, "unavailable");
      assert.match(dump.state.reason, /^rust-analyzer timed_out/);
      assert.equal(
        dump.links.some((l) => l.data?.toolchain),
        false,
      );
    } finally {
      setRunControls({});
    }
  });
});

test("an edit that makes the route partial leaves no earlier outcome; the rows equal a cold index", async () => {
  await scratch(async (root) => {
    const project = join(root, "project");
    writeProject(project, GATES);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const first = await index(project, root, {
      environment: environment(tools),
      store: "warm.sqlite",
    });
    assert.equal(first.state.state, "used");
    assert.ok(
      first.links.some((l) => l.data?.toolchain?.selection === "seen"),
      "the used index records a label",
    );
    // cargo metadata now fails offline (partial), and a Rust file changes.
    fakeToolchain(join(root, "tools"), { scip, metadata: null });
    writeFileSync(
      join(project, "src/a.rs"),
      GATES["src/a.rs"] + "\npub fn added() {}\n",
    );
    const warm = await index(project, root, {
      environment: environment(tools),
      store: "warm.sqlite",
    });
    const cold = await index(project, root, {
      environment: environment(tools),
      store: "cold.sqlite",
    });
    assert.equal(warm.state.state, "partial");
    assert.equal(cold.state.state, "partial");
    assert.equal(
      warm.links.some((l) => l.data?.toolchainOutcome || l.data?.toolchain),
      false,
      "no record or outcome survives",
    );
    sameRows(warm, cold);
  });
});

test("source first: an uncached route leaves source-only answers pending, index runs it, and a cached index answers at once", async () => {
  await scratch(async (root) => {
    await withTrustedTools(root, {}, undefined, async (project, tools) => {
      const first = await executeGraph({
        command: "index",
        root: project,
        rustSourceFirst: true,
      });
      assert.equal(first.sync.complete, true);
      assert.equal(first.toolchain.rust.state, "stale");
      assert.equal(first.toolchain.rust.pending, true);
      assert.equal(runs(tools), 0);
      const upgraded = await executeGraph({ command: "index", root: project });
      assert.equal(upgraded.toolchain.rust.state, "used");
      assert.equal(runs(tools), 1);
      for (const suffix of ["", "-wal", "-shm"])
        await rm(storagePath(project, "graph") + suffix, { force: true });
      const cached = await executeGraph({
        command: "index",
        root: project,
        rustSourceFirst: true,
      });
      assert.equal(cached.toolchain.rust.state, "used");
      assert.equal(cached.toolchain.rust.cached, true);
      assert.equal(runs(tools), 1);
    });
  });
});

test("C-43 source-first: removing all Rust source deactivates its route and never serves old toolchain facts", async () => {
  await scratch(async (root) => {
    await withTrustedTools(root, {}, undefined, async (project, tools) => {
      const first = await executeGraph({ command: "index", root: project });
      assert.equal(first.toolchain.rust.state, "used");
      assert.equal(runs(tools), 1);
      const before = readFileSync(tools.processCalls, "utf8");
      await rm(join(project, "src"), { recursive: true });
      // A Go-only checkout with Go explicitly off has no active route.
      writeFileSync(join(project, "main.go"), "package main\nfunc main() {}\n");
      const query = { command: "search", args: ["caller"], root: project };
      const old = await executeGraph({ ...query, noSync: true });
      assert.equal(old.toolchain, undefined);
      assert.equal(old.sync.complete, false);
      assert.equal(old.data, null);
      assert.ok(
        old.warnings.some((w) => w.code === "rust-toolchain-rows-stale"),
      );
      for (let i = 0; i < 2; i++) {
        const current = await executeGraph(query);
        assert.equal(current.toolchain, undefined);
        assert.equal(current.sync.complete, true);
        assert.deepEqual(current.data.matches, []);
        assert.equal(current.modules.find((m) => m.id === "rust").files, 0);
      }
      const store = openSqliteGraphStore(storagePath(project, "graph"));
      try {
        assert.deepEqual(graphStore.moduleLinks(store, "rust"), []);
        assert.equal(
          graphStore.findSymbols(store).some((s) => s.module === "rust"),
          false,
        );
        assert.equal(
          graphStore
            .links(store)
            .some((l) => l.data?.toolchain || l.data?.toolchainLibrary),
          false,
        );
      } finally {
        graphStore.close(store);
      }
      assert.equal(readFileSync(tools.processCalls, "utf8"), before);
    });
  });
});

const gitIn = (cwd, ...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
        GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
      },
    },
  ).trim();
const NESTED = "1".repeat(40);
/**
 * A child repository (a symbolic link, an executable file and a nested Git
 * link), its export and raw commit object, and a parent checkout (the gate
 * project) that records it at `vendor/child` and leaves it unpopulated.
 */
function gitlinkFixture(root, childFiles = {}, childLinks = {}) {
  const child = join(root, "child-src");
  writeProject(child, {
    "Cargo.toml": '[package]\nname = "child"\nversion = "0.1.0"\n',
    "src/lib.rs": "pub fn child() {}\n",
    "run.sh": "#!/bin/sh\nexit 0\n",
    ".gitmodules":
      '[submodule "inner"]\n\tpath = deps/inner\n\turl = https://example.invalid/inner.git\n',
    ...childFiles,
  });
  chmodSync(join(child, "run.sh"), 0o755);
  execFileSync("ln", ["-s", "src/lib.rs", join(child, "lib-link.rs")]);
  for (const [path, target] of Object.entries(childLinks))
    execFileSync("ln", ["-s", target, join(child, path)]);
  gitIn(child, "init", "-q", "--template=");
  gitIn(child, "add", "-A");
  gitIn(
    child,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${NESTED},deps/inner`,
  );
  gitIn(child, "commit", "-q", "-m", "child");
  const commit = gitIn(child, "rev-parse", "HEAD");
  const tree = gitIn(child, "rev-parse", "HEAD^{tree}");
  const files = join(root, "inputs", "child");
  mkdirSync(files, { recursive: true });
  execFileSync("sh", [
    "-c",
    `git -C "$1" archive HEAD | tar -x -C "$2"`,
    "sh",
    child,
    files,
  ]);
  mkdirSync(join(files, "deps", "inner"), { recursive: true });
  const commitObject = join(root, "inputs", "child.commit");
  writeFileSync(
    commitObject,
    execFileSync("git", ["-C", child, "cat-file", "commit", "HEAD"]),
  );
  const project = join(root, "project");
  writeProject(project, GATES);
  gitIn(project, "init", "-q", "--template=");
  gitIn(project, "add", "-A");
  gitIn(
    project,
    "update-index",
    "--add",
    "--cacheinfo",
    `160000,${commit},vendor/child`,
  );
  gitIn(project, "commit", "-q", "-m", "parent");
  const declaration = {
    version: 1,
    gitlinks: [
      {
        path: "vendor/child",
        files,
        commitObject,
        nested: [{ path: "deps/inner", commit: NESTED }],
      },
    ],
  };
  return { child, commit, tree, files, commitObject, project, declaration };
}
const ids = (dump) => dump.links.map((l) => l.id).sort();

test("C-109: verified Git-link contents reach only the compiler copy, under their own key; warm reuses it and no declaration keys as before", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const env = { environment: environment(tools) };
    const before = treeHash(fx.project);
    const plain = await index(fx.project, root, env);
    assert.equal(plain.state.state, "used");
    assert.equal(plain.state.inputs, undefined);
    let seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    assert.equal(seen.files.includes("vendor/child/src/lib.rs"), false);
    const cold = await index(fx.project, root, {
      ...env,
      rustInputs: fx.declaration,
    });
    assert.equal(cold.state.state, "used", JSON.stringify(cold.state));
    assert.equal(cold.state.cached, false);
    assert.notEqual(cold.state.key, plain.state.key);
    assert.deepEqual(
      cold.state.inputs.gitlinks.map(({ path, commit, tree, nested }) => [
        path,
        commit,
        tree,
        nested,
      ]),
      [["vendor/child", fx.commit, fx.tree, 1]],
    );
    assert.equal(cold.state.inputs.pkgConfig, "absent");
    seen = JSON.parse(readFileSync(tools.seen, "utf8"));
    for (const file of [
      "vendor/child/src/lib.rs",
      "vendor/child/run.sh",
      "vendor/child/lib-link.rs",
      "vendor/child/deps/inner",
    ])
      assert.ok(seen.files.includes(file), file);
    // The checkout is never written; its Git link stays unpopulated.
    assert.equal(treeHash(fx.project), before);
    assert.equal(existsSync(join(fx.project, "vendor")), false);
    // The capture is the same with and without the declaration.
    assert.deepEqual(ids(cold), ids(plain));
    const warm = await index(fx.project, root, {
      ...env,
      rustInputs: fx.declaration,
    });
    assert.equal(warm.state.cached, true);
    assert.equal(warm.state.key, cold.state.key);
    assert.equal(runs(tools), 2);
    // Without the declaration again: the first key, from the cache.
    const again = await index(fx.project, root, env);
    assert.equal(again.state.key, plain.state.key);
    assert.equal(again.state.cached, true);
    assert.equal(runs(tools), 2);
  });
});

test("C-109: Git-link contents that do not match the recorded commit are refused; source-only rows stand", async () => {
  await scratch(async (root) => {
    const fx = gitlinkFixture(root);
    const scip = join(root, "answer.scip");
    writeFileSync(scip, gateScip());
    const tools = fakeToolchain(join(root, "tools"), {
      scip,
      metadata: metadata(),
    });
    const off = await index(fx.project, root, { toolchains: null });
    const lib = join(fx.files, "src", "lib.rs");
    writeFileSync(lib, readFileSync(lib, "utf8").replace("child", "chilD"));
    const dump = await index(fx.project, root, {
      environment: environment(tools),
      rustInputs: fx.declaration,
    });
    assert.equal(dump.state.state, "unavailable");
    assert.match(
      dump.state.reason,
      /^declared compiler inputs: .*vendor\/child contents do not match commit/,
    );
    assert.deepEqual(
      dump.links.map((l) => [l.id, l.resolution, l.targetId]),
      off.links.map((l) => [l.id, l.resolution, l.targetId]),
    );
  });
});
