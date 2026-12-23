// SPDX-License-Identifier: MIT
// R1-A: options for another command are refused, engine errors exit 3, sampled
// runs say they are not exhaustive (text and JSON), and doctor probes what the
// product actually loads.
import { describe, test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cp, mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { dirname, join, resolve } from "node:path";
import { close, openSqliteGraphStore } from "../dist/graph/store.js";
import { nodeCheck } from "../dist/project/doctor.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { writeLocalTrust } from "../dist/project/local-trust.js";
import * as agentWorkspace from "../dist/mcp/workspace.js";
import * as studioService from "../dist/studio/service.js";

// Each test runs its own CLI processes and projects, and passes any
// environment to the child it starts, so the tests run at once.
const cases = [];
const test = (...args) => cases.push(args);

const cliFile = resolve("dist/cli/main.js");
const failWorker = resolve("test/fixtures/r1a/fail-explore-worker.mjs");
const counter = "test/fixtures/explore/counter.pym";
/** The CLI's status and output, without blocking the other tests. */
const cli = (args, { preload, cwd, env, main = cliFile } = {}) =>
  new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      [...(preload ? ["--import", preload] : []), main, ...args],
      { cwd, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.once("error", fail);
    child.once("close", (status, signal) =>
      done({ status, signal, stdout, stderr }),
    );
  });
const behaviour = (stdout) =>
  JSON.parse(stdout).results.filter((r) => r.analysisKind === "behaviour");

test("options for another command and unknown options are refused by name with exit 3", async () => {
  for (const [args, message] of [
    [
      ["verify", counter, "--entry", "Counter", "--seed", "1"],
      /--seed is available for simulate only/,
    ],
    [
      ["check", counter, "--max-samples", "3"],
      /--max-samples is available for simulate only/,
    ],
    [
      ["simulate", counter, "--entry", "Counter", "--state-budget", "10"],
      /--state-budget is available for verify and control only/,
    ],
    [
      ["check", counter, "--target", "json"],
      /--target is available for emit only/,
    ],
    [
      ["verify", counter, "--entry", "Counter", "--no-such-option", "x"],
      /Unknown option --no-such-option/,
    ],
  ]) {
    const result = await cli(args);
    assert.equal(result.status, 3, args.join(" ") + result.stderr);
    assert.match(result.stderr, message, args.join(" "));
  }
});
test("a built-in worker error is a B104 failure with exit 3, never a verdict", async () => {
  for (const command of ["verify", "simulate"]) {
    const result = await cli(
      [command, counter, "--entry", "Counter", "--format", "json"],
      { preload: failWorker },
    );
    assert.equal(result.status, 3, result.stdout + result.stderr);
    const records = behaviour(result.stdout);
    assert.ok(records.length > 0);
    for (const r of records) {
      assert.equal(r.completion, "failed");
      assert.equal(r.outcome, "inconclusive");
      assert.equal(r.exhaustive, false);
      assert.ok(
        r.diagnostics.some((d) => d.code === "B104" && d.severity === "error"),
      );
    }
  }
});
test("only a completed verify is exhaustive; sampled or stopped searches say they are not", async () => {
  const text = await cli(["simulate", counter, "--entry", "Counter"]);
  assert.match(
    text.stdout,
    /no_counterexample \(simulation, sampled, not exhaustive\)/,
  );
  const sampled = behaviour(
    (await cli(["simulate", counter, "--entry", "Counter", "--format", "json"]))
      .stdout,
  );
  assert.ok(sampled.length > 0);
  for (const r of sampled) {
    assert.equal(r.method, "simulation");
    assert.equal(r.completion, "complete");
    assert.equal(r.outcome, "no_counterexample");
    assert.equal(r.exhaustive, false);
  }
  const verified = behaviour(
    (await cli(["verify", counter, "--entry", "Counter", "--format", "json"]))
      .stdout,
  );
  assert.ok(
    verified.every((r) => r.exhaustive === true && r.completion === "complete"),
  );
  const budget = behaviour(
    (
      await cli([
        "verify",
        counter,
        "--entry",
        "Counter",
        "--state-budget",
        "2",
        "--format",
        "json",
      ])
    ).stdout,
  );
  assert.ok(
    budget.every(
      (r) => r.exhaustive === false && r.completion === "incomplete",
    ),
  );
});
const machine =
  "machine Counter { state n: Nat in 0..4 = 0; event advance when n < 4 { n = n + 1; } invariant bounded = n <= 4; }\n";
test("MCP and Studio results carry the same exhaustive field", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-r1a-exhaustive-"));
  try {
    await writeFile(join(root, "main.pym"), machine);
    const agent = agentWorkspace.createAgentWorkspace(root);
    for (const [kind, expected] of [
      ["simulate", false],
      ["verify", true],
    ]) {
      const run = await agentWorkspace.run(
        agent,
        { kind, file: "main.pym", buffers: {}, entry: "Counter", scope: {} },
        new AbortController().signal,
      );
      const summary = agentWorkspace.summary(agent, run);
      assert.equal(summary.exitStatus, 0);
      assert.equal(summary.results.exhaustive, expected);
      if (kind === "simulate") assert.match(summary.meaning, /not exhaustive/);
      const records = run.report.results.filter(
        (r) => r.analysisKind === "behaviour",
      );
      assert.ok(
        records.length > 0 && records.every((r) => r.exhaustive === expected),
      );
    }
    const studio = studioService.createStudioService(root);
    for (const [kind, expected] of [
      ["simulate", false],
      ["verify", true],
    ]) {
      const finished = new Promise((resolve) => {
        const off = studioService.subscribe(studio, (e) => {
          if (
            e.kind === "run" &&
            e.run.status !== "running" &&
            e.run.request.kind === kind
          ) {
            off();
            resolve(e.run);
          }
        });
      });
      await studioService.start(studio, {
        clientId: "r1a",
        revision: 0,
        file: "main.pym",
        buffers: {},
        kind,
        entry: "Counter",
        seed: "42",
        maxSteps: 6,
        maxSamples: 20,
      });
      const run = await finished;
      assert.equal(run.status, "completed");
      const records = run.report.results.filter(
        (r) => r.analysisKind === "behaviour",
      );
      assert.ok(
        records.length > 0 && records.every((r) => r.exhaustive === expected),
        kind,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("doctor's Node check accepts the engines range and refuses older versions", () => {
  for (const version of ["v24.15.0", "v24.21.0", "v25.7.0", "v26.0.0"]) {
    const check = nodeCheck(version);
    assert.equal(check.status, "ready", version);
    assert.match(check.detail, /24\.15\+, 25\.7\+ or 26\+/);
  }
  for (const version of ["v24.0.0", "v24.14.0", "v25.6.0", "v23.11.0"]) {
    const check = nodeCheck(version);
    assert.equal(check.status, "incompatible", version);
    assert.match(
      check.detail,
      /not supported: Pymtheg needs Node 24\.15\+, 25\.7\+ or 26\+/,
    );
  }
});
const doctor = async (options) => {
  const result = await cli(["doctor", "--format", "json"], options);
  return {
    status: result.status,
    report: JSON.parse(result.stdout),
    stderr: result.stderr,
  };
};
const byName = (report) =>
  Object.fromEntries(report.checks.map((c) => [c.name, c]));
test("doctor reports the engines, storage and every code graph language as ready", async () => {
  const { status, report, stderr } = await doctor();
  const checks = byName(report);
  for (const name of [
    "Node",
    "Verifier",
    "Simulator",
    "Storage",
    "Go code graph",
    "Rust code graph",
    "TypeScript code graph",
  ])
    assert.equal(checks[name]?.status, "ready", JSON.stringify(checks[name]));
  assert.equal(report.ready, true);
  assert.equal(status, 0, stderr);
});
test("doctor says when a fetch of Cargo.lock's missing sources fails, without failing", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "pym-doctor-cargo-"));
  const home = await mkdtemp(join(tmpdir(), "pym-doctor-cargo-home-"));
  t.after(async () => {
    await rm(project, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });
  await mkdir(join(project, ".git"));
  await writeFile(
    join(project, "Cargo.toml"),
    '[package]\nname = "app"\nversion = "0.1.0"\n[dependencies]\nkv = "1"\n',
  );
  await writeFile(
    join(project, "Cargo.lock"),
    `version = 4\n[[package]]\nname = "kv"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${"0".repeat(64)}"\n`,
  );
  const { status, report } = await doctor({
    cwd: project,
    env: { ...process.env, CARGO_HOME: home },
  });
  const check = byName(report)["Rust dependency source"];
  assert.equal(check?.status, "missing", JSON.stringify(check));
  // Offline (the tests' Cargo setting) or with no cargo, the fetch fails.
  assert.match(check.detail, /^cargo fetch failed for Cargo\.toml: /);
  assert.equal(report.ready, true);
  assert.equal(status, 0);
});
test("doctor says why a trusted Rust checkout stays source-only and how to add rust-analyzer", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "pym-doctor-route-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, ".git"));
  await writeFile(
    join(project, "Cargo.toml"),
    '[package]\nname = "probe"\nversion = "0.1.0"\n',
  );
  await initializeWorkspace(project);
  await writeLocalTrust(project, "trusted");
  // No rust-analyzer on PATH: the route falls back, and doctor says so.
  const { status, report } = await doctor({
    cwd: project,
    env: { ...process.env, PATH: dirname(process.execPath) },
  });
  const check = byName(report)["Rust toolchain route"];
  assert.equal(check?.status, "missing", JSON.stringify(check));
  assert.match(check.detail, /source-only.*rustup component add rust-analyzer/);
  assert.equal(report.ready, true);
  assert.equal(status, 0);
});
test("doctor says a project without Cargo.lock derives versions as Cargo resolves them", async (t) => {
  const project = await mkdtemp(join(tmpdir(), "pym-doctor-nolock-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await mkdir(join(project, ".git"));
  await writeFile(
    join(project, "Cargo.toml"),
    '[package]\nname = "app"\nversion = "0.1.0"\n',
  );
  const { status, report } = await doctor({ cwd: project });
  const check = byName(report)["Rust dependency source"];
  assert.equal(check?.status, "ready", JSON.stringify(check));
  assert.match(
    check.detail,
    /^No Cargo\.lock; versions derived as Cargo resolves them/,
  );
  assert.equal(status, 0);
});
test("doctor exits 3 when an engine probe fails", async () => {
  const { status, report } = await doctor({ preload: failWorker });
  const checks = byName(report);
  assert.equal(checks.Verifier.status, "failed");
  assert.equal(checks.Simulator.status, "failed");
  assert.equal(report.ready, false);
  assert.equal(status, 3);
});
test("doctor exits 3 when the vendored Rust grammar is corrupt, the project store is newer or the design folder will not load", async () => {
  // A copy of the built product, so the language module resolves its own
  // grammar relative to its compiled file exactly as an installed package does.
  const root = await mkdtemp(join(tmpdir(), "pym-r1a-doctor-"));
  try {
    await cp("dist", join(root, "dist"), { recursive: true });
    for (const folder of ["grammars", "readers", "src/graph/languages"])
      await cp(folder, join(root, folder), { recursive: true });
    await cp("package.json", join(root, "package.json"));
    await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
    const project = join(root, "project");
    await mkdir(project);
    const main = join(root, "dist/cli/main.js");
    await writeFile(
      join(root, "grammars/rust/tree-sitter-rust.wasm"),
      "not a wasm module",
    );
    // A planning store from a newer Pymtheg is reported, never opened.
    await mkdir(join(project, ".pymtheg/shared"), { recursive: true });
    const newer = new DatabaseSync(
      join(project, ".pymtheg/shared/architecture.sqlite"),
    );
    newer.exec("CREATE TABLE meta (key TEXT); PRAGMA user_version=99;");
    newer.close();
    await mkdir(join(project, ".pymtheg/rebuildable"));
    await writeFile(
      join(project, ".pymtheg/rebuildable/code-graph.sqlite"),
      "not SQLite",
    );
    // A design folder a command would refuse to load is reported too.
    await mkdir(join(project, ".pymtheg/design/plan"), { recursive: true });
    await writeFile(join(project, ".pymtheg/design/plan/order"), "gone\n");
    const { status, report } = await doctor({ main, cwd: project });
    const checks = byName(report);
    assert.equal(checks["Rust code graph"].status, "failed");
    assert.match(
      checks["Rust code graph"].detail,
      /tree-sitter-rust\.wasm.*Install Pymtheg again/,
    );
    assert.equal(checks["Go code graph"].status, "ready");
    assert.equal(checks["Project store"].status, "failed");
    assert.match(checks["Project store"].detail, /newer Pymtheg/);
    assert.equal(checks["Project code graph"].status, "failed");
    assert.match(
      checks["Project code graph"].detail,
      /graph\.sqlite.*backup folder.*pymtheg graph index.*saved code links/,
    );
    assert.equal(checks["Project design"].status, "failed");
    assert.match(checks["Project design"].detail, /plan\/order names gone/);
    assert.equal(report.ready, false);
    assert.equal(status, 3);
    // A graph that does not say whose it is, is not used.
    const graph = join(project, ".pymtheg/rebuildable/code-graph.sqlite");
    await rm(graph);
    const nameless = openSqliteGraphStore(graph);
    nameless.db.exec("DELETE FROM graph_meta WHERE key='project'");
    close(nameless);
    const again = byName((await doctor({ main, cwd: project })).report);
    assert.equal(again["Project code graph"].status, "failed");
    assert.match(
      again["Project code graph"].detail,
      /no project identity; rebuild the index/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

describe("built-in engines and doctor", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
