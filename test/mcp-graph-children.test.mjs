// SPDX-License-Identifier: MIT
import "./isolated-config.ts";
// C-54: cancelling a graph job over MCP ends the toolchain's processes. The
// production job manager and graph worker run an index with the Go route
// on; a fake `go` starts a child in its process group that can never finish
// while it "builds" the helper, writes both pids (the readiness handshake)
// and waits. No test asserts a time.
//
// C-50 review: every wait has a bound that ends the test, and whatever a
// test found, every process it started is killed in its `finally` (the
// spawned CLI or server through its own handle, the fake go's group by
// owned kill), so a failing test ends and leaves nothing running.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { until } from "./until.ts";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  OWNER_VARIABLE,
  endChild,
  killMarked,
  killReported,
  ownerToken,
} from "./owned-processes.ts";
import { running } from "./process-safety.ts";
import { killGroup } from "../dist/backends/child-groups.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import {
  toolchainWorkDirectory,
  trustFile,
} from "../dist/project/local-trust.js";
import * as graphJobs from "../dist/mcp/graph-jobs.js";

// Opus review of 865f2d6c: every kill here proves ownership by the marker
// and this file's owner token, which every process it starts inherits (the
// fake go exports it itself: the Go runner gives it a closed environment).
const owner = ownerToken();
process.env[OWNER_VARIABLE] = owner;

const PROJECT = {
  "go.mod": "module example.com/hang\n\ngo 1.22\n",
  "a.go": "package hang\n\nfunc F() {}\n",
};

/** A fake `go` at <dir>/goroot/bin/go whose `go build` starts a child and never finishes. */
function fakeGo(dir) {
  const goroot = join(dir, "goroot");
  mkdirSync(join(goroot, "bin"), { recursive: true });
  const go = join(goroot, "bin", "go");
  const script = join(goroot, "bin", "go.cjs");
  // The Go runner's environment is closed, so the wrapper puts this file's
  // owner token back and execs the script: the same pid and group, its
  // command line carrying the script's path.
  writeFileSync(
    go,
    `#!/bin/sh
${OWNER_VARIABLE}=${owner}
export ${OWNER_VARIABLE}
exec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"
`,
  );
  writeFileSync(
    script,
    `const fs = require("fs"), cp = require("child_process");
const a = process.argv.slice(2);
if (a[0] === "env") {
  console.log(JSON.stringify({ GOVERSION: "go1.22.0", GOROOT: ${JSON.stringify(join(realpathSync(dir), "goroot"))}, GOHOSTOS: "linux", GOHOSTARCH: "amd64" }));
  process.exit(0);
}
if (a[0] === "build") {
  const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  // Written whole, then renamed: a reader that sees ready.json sees it all.
  fs.writeFileSync(${JSON.stringify(join(dir, "ready.json.tmp"))}, JSON.stringify({ go: process.pid, child: child.pid }));
  fs.renameSync(${JSON.stringify(join(dir, "ready.json.tmp"))}, ${JSON.stringify(join(dir, "ready.json"))});
  setInterval(() => {}, 1000);
  return;
}
process.exit(2);
`,
  );
  chmodSync(go, 0o755);
  return realpathSync(go);
}

/** A fake `rustc`, first on PATH, that starts a child and never answers; or,
 * with `probes`, only where it is to expand a macro, of which it has two. */
function fakeRustc(dir, probes) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const rustc = join(bin, "rustc");
  const ready = join(dir, "ready.json");
  writeFileSync(
    rustc,
    `#!${process.execPath}
const fs = require("fs"), cp = require("child_process");
// Its facts are kept by its version, in a folder all test runs share.
const said = { "-vV": ${JSON.stringify(`rustc of ${dir}`)}, "--print": ${JSON.stringify(dir)} }[process.argv[2]];
if (${!!probes} && said) return void console.log(said);
const child = cp.spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
fs.writeFileSync(${JSON.stringify(ready)} + ".tmp", JSON.stringify({ go: process.pid, child: child.pid }));
fs.renameSync(${JSON.stringify(ready)} + ".tmp", ${JSON.stringify(ready)});
setInterval(() => {}, 1000);
`,
  );
  chmodSync(rustc, 0o755);
  const core = join(dir, "lib/rustlib/src/rust/library/core/src");
  mkdirSync(core, { recursive: true });
  const macro = (name) =>
    `#[rustc_builtin_macro]\n#[macro_export]\nmacro_rules! ${name} { () => {}; }\n`;
  writeFileSync(join(core, "lib.rs"), macro("one") + macro("two"));
  return `${bin}${delimiter}${process.env.PATH}`;
}

async function trustedProject(root, rust = false) {
  const project = join(root, "project");
  for (const [path, text] of Object.entries(PROJECT)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  await initializeWorkspace(project, undefined, { trust: "trusted" });
  const go = fakeGo(join(root, "tools"));
  const file = trustFile();
  const answers = JSON.parse(readFileSync(file, "utf8"));
  answers.checkouts[realpathSync(project)].toolchain = { go, rust };
  writeFileSync(file, JSON.stringify(answers));
  process.env.GOPATH = join(root, "gopath");
  return {
    project: realpathSync(project),
    ready: join(root, "tools", "ready.json"),
  };
}
/**
 * Kills the fake toolchain's process group, whatever the test did, so a
 * failing test leaves nothing running. The fake go is the leader of its
 * group, and its child is in that group. C-50 review: it is found by its
 * command line (its script is in the ready file's folder), not only through
 * the ready file, so a fake go that never became ready is killed too.
 * Without /proc (macOS) neither proof can be read; the ready file in this
 * test's own scratch folder, written by the fake go itself, is the proof
 * then, and its group is killed by the pid it wrote.
 */
function killFake(ready) {
  const marker = dirname(ready);
  let go;
  try {
    go = JSON.parse(readFileSync(ready, "utf8")).go;
  } catch {
    /* never written whole */
  }
  if (!existsSync("/proc/self/stat")) {
    killGroup(go);
    return;
  }
  killReported(go, marker, owner);
  // Only the fake go this test started (test/owned-processes.ts).
  killMarked(marker, owner);
}
const buildFolders = (project) => {
  const dir = join(toolchainWorkDirectory(project), "go");
  return existsSync(dir)
    ? readdirSync(dir).filter((n) => n.startsWith("build-"))
    : [];
};

test("cancelling an MCP index ends the Go toolchain and the child it started, and its folder is removed", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-children-"));
  let jobs;
  try {
    const { project, ready } = await trustedProject(root);
    jobs = graphJobs.createGraphJobs(project);
    const job = graphJobs.start(jobs, { command: "index" });
    await until(() => existsSync(ready) || job.state !== "running");
    assert.ok(
      existsSync(ready),
      `job ${job.state}: ${JSON.stringify(job.error)}`,
    );
    const pids = JSON.parse(readFileSync(ready, "utf8"));
    // Without a /proc (macOS) the same answer comes from ps.
    const noProc = join(root, "no-proc");
    assert.ok(running(pids.go) && running(pids.child));
    assert.ok(running(pids.go, noProc) && running(pids.child, noProc));
    await graphJobs.cancel(jobs, job.id);
    assert.equal(job.state, "cancelled");
    await until(() => !running(pids.go) && !running(pids.child));
    assert.ok(!running(pids.go, noProc) && !running(pids.child, noProc));
    // The worker answered the abort after the route removed its folder.
    assert.deepEqual(buildFolders(project), []);
  } finally {
    // C-50 review: closed whatever the assertions found, so a failed
    // assertion ends the test instead of leaving its worker running.
    await (jobs && graphJobs.close(jobs));
    killFake(join(root, "tools", "ready.json"));
    await rm(root, { recursive: true, force: true });
  }
});

test("a server that exits with a job running kills its toolchain processes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-children-"));
  let server;
  try {
    const { project, ready } = await trustedProject(root);
    // The server script is a file: a worker inherits the process's flags,
    // and --input-type applies only to -e.
    const script = join(root, "server.mjs");
    writeFileSync(
      script,
      `import { existsSync } from "node:fs";
const graphJobs = await import(${JSON.stringify(new URL("../dist/mcp/graph-jobs.js", import.meta.url).href)});
const jobs = graphJobs.createGraphJobs(${JSON.stringify(project)});
const job = graphJobs.start(jobs, { command: "index" });
const wait = () => existsSync(${JSON.stringify(ready)}) ? process.exit(0) : job.state !== "running" ? (console.error("job " + job.state + ": " + JSON.stringify(job.error)), process.exit(3)) : setTimeout(wait, 5);
wait();`,
    );
    server = spawn(
      process.execPath,
      [
        "--import",
        fileURLToPath(new URL("./isolated-config.ts", import.meta.url)),
        script,
      ],
      { stdio: ["ignore", "inherit", "inherit"], env: process.env },
    );
    const exit = new Promise((resolve) => server.once("exit", resolve));
    const code = await exit;
    assert.equal(code, 0);
    const pids = JSON.parse(readFileSync(ready, "utf8"));
    await until(() => !running(pids.go) && !running(pids.child));
  } finally {
    endChild(server);
    killFake(join(root, "tools", "ready.json"));
    await rm(root, { recursive: true, force: true });
  }
});

for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"])
  test(`a CLI graph index stopped by ${signal} kills its toolchain children`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-cli-children-"));
    let cli;
    try {
      // Two of them while the Rust reader asks the toolchain: its version, or
      // how its macros expand, one after the other.
      const rust = signal !== "SIGTERM";
      const { project, ready } = await trustedProject(root, rust);
      const env = { ...process.env };
      if (rust) {
        env.PATH = fakeRustc(join(root, "tools"), signal === "SIGHUP");
        renameSync(join(project, "a.go"), join(project, "a.rs"));
        writeFileSync(join(project, "a.rs"), "pub fn a() {}\n");
        writeFileSync(
          join(project, "Cargo.toml"),
          '[package]\nname = "hang"\nversion = "0.1.0"\n',
        );
      }
      cli = spawn(
        process.execPath,
        [
          fileURLToPath(new URL("../dist/cli/main.js", import.meta.url)),
          "graph",
          "index",
          "--root",
          project,
          "--json",
        ],
        { stdio: ["ignore", "ignore", "inherit"], env },
      );
      let exited = false;
      const exit = new Promise((resolve) =>
        cli.once("exit", (code, sig) => {
          exited = true;
          resolve({ code, sig });
        }),
      );
      await until(() => existsSync(ready) || exited);
      assert.ok(
        existsSync(ready),
        "the CLI ended before the fake tool was ready",
      );
      const pids = JSON.parse(readFileSync(ready, "utf8"));
      cli.kill(signal);
      const { code } = await exit;
      // An interrupted graph command exits 130.
      assert.equal(code, 130);
      // Also one that it started last.
      const last = JSON.parse(readFileSync(ready, "utf8"));
      for (const { go, child } of [pids, last])
        await until(() => !running(go) && !running(child));
    } finally {
      endChild(cli);
      killFake(join(root, "tools", "ready.json"));
      await rm(root, { recursive: true, force: true });
    }
  });
