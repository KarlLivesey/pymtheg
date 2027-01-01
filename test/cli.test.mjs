// SPDX-License-Identifier: MIT
// CLI errors and exit codes a user sees: actionable messages on stderr, no
// raw filesystem errors, help for every command, write failures reported.
import { describe, test as nodeTest } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve, join } from "node:path";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { analyseFile } from "../dist/analysis/index.js";
import { exitStatus } from "../dist/reporting/report.js";
import { lower, initial } from "../dist/behaviour/model.js";

// Each test runs its own CLI processes on its own files, so they run at once.
const cases = [];
const test = (...args) => cases.push(args);

const cli = resolve("dist/cli/main.js");
/** The CLI's status and output, without blocking the other tests. */
const run = (args, options = {}) =>
  new Promise((done, fail) => {
    const child = spawn(process.execPath, [cli, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (text) => (stdout += text));
    child.stderr?.setEncoding("utf8").on("data", (text) => (stderr += text));
    child.once("error", fail);
    child.once("close", (status, signal) =>
      done({ status, signal, stdout, stderr }),
    );
  });
const missing = "/tmp/does-not-exist-pymtheg-error-test.pym";

test("invocation failures explain the action on stderr without raw errors", async () => {
  for (const args of [
    ["check", missing],
    ["check", missing, "--format", "portable"],
    ["scaffold", missing],
  ]) {
    const result = await run(args);
    assert.equal(result.status, 3, result.stdout + result.stderr);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      /Design file not found:.*relative to the current folder/,
    );
    assert.doesNotMatch(
      result.stderr,
      /I001|ENOENT|snapshot unavailable|:0 error/,
    );
  }
  const json = await run(["check", missing, "--format", "json"]);
  assert.equal(JSON.parse(json.stdout).session.state, "Failed");
  const invalid = await run(["not-a-command"]);
  assert.equal(invalid.status, 3);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /Commands:.*studio/);
  const entry = await run(["simulate", "examples/mvp/algorithm.pym"]);
  assert.equal(entry.status, 3);
  assert.equal(entry.stdout, "");
  assert.match(entry.stderr, /Available entries:.*nestedScan/);

  const root = mkdtempSync(join(tmpdir(), "pym-import-explanation-"));
  try {
    const file = join(root, "main.pym");
    writeFileSync(
      file,
      'import "../../missing-outside/design.pym";\nflow main() -> Unit { return unit; }',
    );
    const imported = await run(["check", file]);
    assert.equal(imported.status, 1);
    const output = imported.stdout + imported.stderr;
    assert.match(output, /Source file was not found.*Check the import path/);
    assert.doesNotMatch(output, /ENOENT|lstat/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("graph help lists every action, a graph action alone points to it, and every command accepts help before validating its missing arguments", async () => {
  const graph = await run(["graph", "--help"]);
  assert.equal(graph.status, 0, graph.stderr);
  for (const action of [
    "index",
    "status",
    "search",
    "symbol",
    "callers",
    "callees",
    "path",
    "impact",
    "explore",
    "file",
    "uses",
    "references",
    "implementations",
  ])
    assert.match(graph.stdout, new RegExp(`^  ${action}\\b`, "m"));
  // plan has its own usage too.
  assert.match((await run(["plan", "--help"])).stdout, /^ {2}versions\b/m);
  const index = await run(["index"]);
  assert.equal(index.status, 3);
  assert.match(
    index.stderr + index.stdout,
    /Did you mean: pymtheg graph index\?/,
  );
  for (const command of [
    "init",
    "import-architecture",
    "mcp",
    "studio",
    "scaffold",
  ]) {
    const result = await run([command, "--help"]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    for (const expected of [
      /init \[DIRECTORY\]/,
      /--import-docs/,
      /--source-name/,
      /--resolutions/,
      /mcp \[PROJECT_DIRECTORY\] \[--plugin TARGET=PATH\]/,
      /^Then: .*; pymtheg mcp$/m,
      /serves the project the agent is opened in/,
    ])
      assert.match(result.stdout, expected);
  }
});

test(
  "a full stdout fails the command with the reason; a full stderr does not",
  { skip: !existsSync("/dev/full") && "needs /dev/full" },
  async () => {
    const full = openSync("/dev/full", "w");
    try {
      for (const args of [
        ["--help"],
        ["trust", "--list", "--format", "json"],
      ]) {
        const result = await run(args, { stdio: ["ignore", full, "pipe"] });
        assert.equal(result.signal, null);
        assert.notEqual(result.status, 0, result.stderr);
        assert.match(result.stderr, /ENOSPC|no space/i);
      }
      const quietErrors = await run(["--help"], {
        stdio: ["ignore", "pipe", full],
      });
      assert.equal(quietErrors.status, 0);
      assert.equal(quietErrors.stdout, (await run(["--help"])).stdout);
    } finally {
      closeSync(full);
    }
  },
);

const counter = (value) =>
  `machine Counter {\n  state count: Int in 1..2 = ${value};\n  invariant safe = true;\n}\n`;
const analyse = (text) =>
  analyseFile("/tmp/initial-domain.pym", () => {}, {
    buffers: { "/tmp/initial-domain.pym": text },
  });

test("an out-of-range starting value is a located design error that blocks exploration", () => {
  for (const value of ["0", "3", "1 + 2", "-2", "2 * 2"]) {
    const { ir, report } = analyse(counter(value));
    const finding = report.diagnostics.find((d) => d.code === "B012");
    assert.ok(finding, value);
    assert.equal(
      counter(value).slice(finding.span.start, finding.span.end),
      value,
    );
    assert.match(finding.message, /outside.*1\.\.2/);
    assert.equal(exitStatus(report), 1);
    assert.equal(lower(ir, "Counter").kind, "incomplete");
  }
  for (const value of ["1", "2", "3 - 1"])
    assert.equal(exitStatus(analyse(counter(value)).report), 0);
  const computed = lower(analyse(counter("3 - 1")).ir, "Counter");
  assert.equal(computed.kind, "supported");
  assert.equal(initial(computed.model.machine).count, 2n);
  const unknown = analyse(counter('unknown "choose a starting value"'));
  assert.equal(
    unknown.report.diagnostics.some((d) => d.code === "B012"),
    false,
  );
  assert.notEqual(exitStatus(unknown.report), 0);
});

test("CLI and MCP report the same located design errors and pending obligations; verify's exit status answers for its entry", async () => {
  const root = mkdtempSync(join(tmpdir(), "pym-init-domain-"));
  const file = join(root, "main.pym");
  let client;
  try {
    writeFileSync(file, counter("0"));
    const checked = await run(["check", file]);
    assert.equal(checked.status, 1, checked.stdout + checked.stderr);
    assert.match(checked.stdout, /main.pym:2:30.*B012/);
    client = new Client({ name: "initial-domain", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [cli, "mcp", root],
        stderr: "pipe",
      }),
    );
    const call = async (name, args) => {
      const r = await client.callTool({ name, arguments: args });
      return r.structuredContent ?? JSON.parse(r.content[0].text);
    };
    const section = async (runId, name) =>
      (await call("read_run", { runId, section: name })).items;
    for (const result of [
      await call("check_design", { file: "main.pym" }),
      await call("explore_behaviour", {
        file: "main.pym",
        entry: "Counter",
        method: "simulate",
      }),
    ]) {
      assert.equal(result.exitStatus, 1);
      const findings = await section(result.runId, "findings");
      assert.ok(findings.some((d) => d.code === "B012"));
    }
    writeFileSync(
      file,
      "op use(n: Nat) -> Unit requires n > 0 effects(remote.Net);\nflow caller(n: Nat) -> Unit effects(remote.Net) {\n  call use(n);\n  return unit;\n}\n",
    );
    const pending = await run(["check", file]);
    assert.equal(pending.status, 2, pending.stdout + pending.stderr);
    assert.match(
      pending.stdout,
      /Whether n > 0 holds here, as use asks\. \(.*main.pym:3:3\) Write `requires n > 0` in caller/,
    );
    // What verify cannot lower yet is a note in check, not an error.
    assert.match(
      pending.stdout,
      /main.pym:2:1 info B018: verify cannot check caller yet: Operation use has external effects/,
    );
    const properties = await section(
      (await call("check_design", { file: "main.pym" })).runId,
      "properties",
    );
    assert.ok(
      properties.some((item) =>
        item.outstandingObligations?.some((text) => /main.pym:3:3/.test(text)),
      ),
    );
    // Another declaration's open result does not decide verify's entry.
    writeFileSync(
      file,
      counter("1") + 'rule later(n: Nat) -> Bool = unknown "decide later";\n',
    );
    const open = await run(["check", file]);
    assert.equal(open.status, 2, open.stdout + open.stderr);
    const verified = await run(["verify", file, "--entry", "Counter"]);
    assert.equal(verified.status, 0, verified.stdout + verified.stderr);
    // One stopped search can leave several properties unresolved.
    writeFileSync(file, "flow main() -> Unit { assert true; }\n");
    const stopped = await run([
      "verify",
      file,
      "--entry",
      "main",
      "--state-budget",
      "1",
    ]);
    assert.equal(stopped.status, 2, stopped.stderr);
    assert.equal(stopped.stdout.match(/warning B108/g)?.length, 1);
    assert.match(
      stopped.stdout,
      /affected: main\/invariant\/assertionsHold, main\/state-domains/,
    );
    assert.equal(
      stopped.stdout.match(/inconclusive \(finite_model_check, incomplete\)/g)
        ?.length,
      2,
    );
    assert.equal(stopped.stdout.match(/assumptions:/g)?.length, 1);
    // An imported rule of the same name is not an entry: the one flow
    // verifies. Two flows of that name stay ambiguous.
    const library = join(root, "library.pym");
    writeFileSync(library, 'rule main() -> Bool = unknown "decide later";\n');
    writeFileSync(
      file,
      'import "./library.pym";\nflow main() -> Unit { return unit; }\n',
    );
    const sole = await run(["verify", file, "--entry", "main"]);
    assert.equal(sole.status, 0, sole.stdout + sole.stderr);
    writeFileSync(library, "flow main() -> Unit { return unit; }\n");
    const twice = await run(["verify", file, "--entry", "main"], { cwd: root });
    assert.equal(twice.status, 2, twice.stdout + twice.stderr);
    assert.match(twice.stdout + twice.stderr, /Entry main is .*ambiguous/);
    assert.match(twice.stdout + twice.stderr, /'library\.pym#main'/);
    assert.match(twice.stdout + twice.stderr, /'main\.pym#main'/);
    mkdirSync(join(root, ".pymtheg"), { recursive: true });
    const local = { file: "main.pym", entry: "main" };
    const saveScenarios = (scenarios) =>
      writeFileSync(
        join(root, ".pymtheg", "settings.json"),
        JSON.stringify({ version: 1, scenarios }),
      );
    saveScenarios({ local });
    const replay = ["verify", file, "--scenario", "local", "--format", "json"];
    const saved = await run(replay);
    assert.equal(saved.status, 0, saved.stdout + saved.stderr);
    const savedReport = JSON.parse(saved.stdout);
    assert.equal(savedReport.session.entry, realpathSync(file) + "#main");
    const subfolder = join(root, "subfolder");
    mkdirSync(subfolder);
    const byName = await run(
      ["verify", "--scenario", "local", "--format", "json"],
      { cwd: subfolder },
    );
    assert.equal(byName.status, saved.status, byName.stdout + byName.stderr);
    assert.equal(
      JSON.parse(byName.stdout).session.entry,
      realpathSync(file) + "#main",
    );
    const named = await call("explore_behaviour", {
      scenario: "local",
      method: "verify",
    });
    assert.equal(named.session.entry, "main.pym#main");
    assert.match(named.sourceDigest, /^[0-9a-f]{64}$/);
    assert.equal(named.sourceDigest, savedReport.snapshot.sourceDigest);
    const settings = (report) =>
      report.results.find((r) => r.analysisKind === "behaviour").scope
        .settingsDigest;
    assert.match(named.coverage.settingsDigest, /^[0-9a-f]{64}$/);
    assert.equal(named.coverage.settingsDigest, settings(savedReport));
    assert.equal(named.exitStatus, saved.status);
    assert.equal(named.scenario.name, "local");
    const read = () => call("read_run", { runId: named.runId });
    saveScenarios({ local, other: local });
    assert.equal((await read()).scenario.status, "unchanged");
    saveScenarios({ local: { ...local, scope: { maxStates: 1 } } });
    const old = await read();
    assert.equal(old.scenario.status, "changed");
    assert.deepEqual(old.session.staleFiles, []);
    assert.deepEqual(old.coverage, named.coverage);
    saveScenarios({ local });
    const imported = await run([...replay, "--entry", "library.pym#main"], {
      cwd: root,
    });
    assert.equal(imported.status, 0, imported.stdout + imported.stderr);
    const importedReport = JSON.parse(imported.stdout);
    assert.notEqual(settings(importedReport), settings(savedReport));
    assert.equal(importedReport.session.entry, realpathSync(library) + "#main");
  } finally {
    await client?.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("CLI", { concurrency: true }, () => {
  for (const args of cases) nodeTest(...args);
});
