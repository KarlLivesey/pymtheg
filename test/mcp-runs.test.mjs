// SPDX-License-Identifier: MIT
// MCP runs: emitted output, trials, cancellation and project inventories.
import "./isolated-config.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import {
  mkdtemp,
  writeFile,
  readFile,
  rm,
  access,
  mkdir,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { analyseFile } from "../dist/analysis/index.js";
import * as agentWorkspace from "../dist/mcp/workspace.js";

const digest = (text) => createHash("sha256").update(text).digest("hex");
async function withClient(source, callback, plugin = false) {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-emission-"));
  let client;
  try {
    await writeFile(join(root, "main.pym"), source);
    const args = [resolve("dist/cli/main.js"), "mcp", root];
    if (plugin) {
      const entry = join(root, "emitter.mjs");
      await writeFile(
        entry,
        `import * as base from ${JSON.stringify(pathToFileURL(resolve("examples/plugins/javascript.mjs")).href)}; import {appendFileSync} from 'node:fs'; export const apiVersion=base.apiVersion,target=base.target,extension=base.extension;export function emit(d){appendFileSync(${JSON.stringify(join(root, "calls"))},'called\\n');return base.emit(d);}`,
      );
      args.push("--plugin", "javascript=" + entry);
    }
    client = new Client({ name: "emission-acceptance", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args,
        stderr: "pipe",
      }),
    );
    const call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args });
      assert.equal(response.isError, undefined, JSON.stringify(response));
      assert.ok(
        Buffer.byteLength(response.content[0].text) <= 262144,
        "Every reply must fit the published transport budget",
      );
      return response.structuredContent ?? JSON.parse(response.content[0].text);
    };
    await callback(call, root);
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
}
async function readAll(call, emissionId, section) {
  let offset = 0,
    text = "",
    expectedHash;
  for (;;) {
    const page = await call("read_scaffold", { emissionId, section, offset });
    assert.equal(page.offset, offset);
    expectedHash ??= page.contentHash;
    assert.equal(page.contentHash, expectedHash);
    text += page.text;
    if (page.nextOffset === null) {
      assert.equal(text.length, page.totalCharacters);
      break;
    }
    assert.ok(page.nextOffset > offset);
    offset = page.nextOffset;
  }
  assert.equal(digest(text), expectedHash);
  return text;
}
test("large MCP code output is delivered exactly through bounded artifact pages", async () =>
  withClient(
    Array.from(
      { length: 1000 },
      (_, i) => `type Record${i} = { identifier: Nat, description: String };`,
    ).join("\n") + "\nop inspect(value: Record0) -> Bool;",
    async (call) => {
      const checked = await call("check_design", { file: "main.pym" });
      const output = await call("emit_scaffold", {
        runId: checked.runId,
        mode: "contracts",
      });
      assert.equal(output.requiresPaging, true);
      assert.equal(output.readTool, "read_scaffold");
      assert.equal(output.omittedCount, 0);
      const source = await readAll(call, output.emissionId, "source");
      assert.match(source, /interface Record999/);
      assert.match(source, /interface PymthegContracts/);
      assert.doesNotMatch(source, /throw new/);
      const manifest = JSON.parse(
        await readAll(call, output.emissionId, "manifest"),
      );
      assert.equal(manifest.entries.length, 1001);
      const details = JSON.parse(
        await readAll(call, output.emissionId, "details"),
      );
      assert.equal(details.symbols.length, 1001);
      assert.deepEqual(details.omitted, []);
      assert.equal(output.snapshotId, checked.snapshotId);
    },
  ));
test("reading retained output never reruns a registered emitter", async () =>
  withClient(
    "op inspect() -> Bool;",
    async (call, root) => {
      const checked = await call("check_design", { file: "main.pym" });
      const output = await call("emit_scaffold", {
        runId: checked.runId,
        target: "javascript",
      });
      assert.equal(output.requiresPaging, false);
      assert.match(output.source, /Not implemented/);
      assert.equal(await readFile(join(root, "calls"), "utf8"), "called\n");
      await writeFile(join(root, "main.pym"), "op changed() -> Unit;");
      const newer = await call("check_design", { file: "main.pym" });
      assert.notEqual(newer.snapshotId, checked.snapshotId);
      for (const section of ["source", "manifest", "details"])
        await readAll(call, output.emissionId, section);
      const retained = await call("read_scaffold", {
        emissionId: output.emissionId,
      });
      assert.equal(retained.snapshotId, checked.snapshotId);
      assert.equal(retained.text, output.source);
      assert.equal(await readFile(join(root, "calls"), "utf8"), "called\n");
    },
    true,
  ));

test("real MCP agrees with negative-list trials, surfaces mixed caller findings and retains partial code", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-loop-sound-"));
  let client;
  try {
    client = new Client({ name: "loop-soundness", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const call = async (name, args) => {
      const r = await client.callTool({ name, arguments: args });
      assert.equal(r.isError, undefined, JSON.stringify(r));
      return r.structuredContent ?? JSON.parse(r.content[0].text);
    };
    const source =
      "op r(q: Int) -> Unit requires q >= 0; flow f(xs: List<Int>) -> Unit bound xs <= 3 { for x in xs { call r(x); } return unit; }";
    const checked = await call("check_design", {
      file: "lists.pym",
      buffers: { "lists.pym": source },
    });
    const properties = await call("read_run", {
      runId: checked.runId,
      section: "properties",
    });
    const property = properties.items.find((p) =>
      p.propertyId.includes("/call-contract/"),
    );
    assert.ok(property);
    assert.equal(property.outcome, "counterexample");
    assert.equal(property.witnessValidation, "source_replayed");
    const trial = await call("try_inputs", {
      runId: checked.runId,
      entry: "f",
      inputs: { xs: ["-5"] },
    });
    assert.equal(trial.result.completion, "violated");
    assert.match(trial.result.message, /Call precondition failed/);
    assert.equal(trial.result.violation.code, "precondition");
    assert.equal(trial.result.violation.span.file, "lists.pym");
    assert.equal(
      trial.result.violation.span.start,
      source.indexOf("call r(x)"),
    );
    assert.equal(trial.result.violation.condition.file, "lists.pym");
    assert.equal(
      trial.result.violation.condition.start,
      source.indexOf("q >= 0"),
    );
    const echoRun = await call("check_design", {
      file: "echo.pym",
      buffers: {
        "echo.pym":
          "type D = { file: String }; flow echo(d: D) -> D { return d; }",
      },
    });
    const echo = await call("try_inputs", {
      runId: echoRun.runId,
      entry: "echo",
      inputs: { d: { file: "/literal/model/value" } },
    });
    assert.equal(echo.result.completion, "complete");
    assert.equal(echo.result.output.fields.file, "/literal/model/value");
    const mixed = await call("check_design", {
      file: "mixed.pym",
      buffers: {
        "mixed.pym":
          "op r(patient: String, q: Nat) -> Unit requires q > 0; flow f(patient: String, n: Nat) -> Unit { call r(patient,n); return unit; }",
      },
    });
    const findings = await call("read_run", {
      runId: mixed.runId,
      section: "findings",
    });
    assert.ok(
      findings.items.some(
        (d) => d.code === "C004" && /source inputs.*n.*0/.test(d.message),
      ),
    );
    const unsupported = await call("check_design", {
      file: "unknown.pym",
      buffers: {
        "unknown.pym":
          'op r(s: String) -> Unit requires s != "" effects(remote.Net); flow f(s: String) -> Unit effects(remote.Net) { call r(s); return unit; }',
      },
    });
    const unresolved = await call("read_run", {
      runId: unsupported.runId,
      section: "findings",
    });
    assert.ok(
      unresolved.items.some(
        (d) => d.code === "C007" && /unresolved/.test(d.why),
      ),
    );
    await assert.rejects(access(join(root, "lists.pym")), { code: "ENOENT" });
    await writeFile(
      join(root, "good.ts"),
      "export function ready(){return true;}",
    );
    await writeFile(join(root, "vendor.js"), " ".repeat(2 * 1024 * 1024 + 1));
    await call("observe_implementation", {
      files: ["good.ts", "vendor.js"],
      label: "Partially captured",
      expectedRevision: null,
      trust: "source-only",
    });
    const graph = await call("read_implementation", {
      section: "graph",
      mode: "existing",
    });
    assert.equal(graph.coverage.declarations, "partial");
    assert.ok(graph.items.some((n) => n.name === "ready"));
    assert.match(
      graph.limitations.join("\n"),
      /vendor.js.*2 MiB|2 MiB.*vendor.js/,
    );
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a new MCP check waits for cancelled work cleanup instead of reporting a spurious busy error", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-cancel-retry-"));
  let release, started;
  const cleaning = new Promise((r) => (release = r)),
    ready = new Promise((r) => (started = r));
  let calls = 0;
  const workspace = agentWorkspace.createAgentWorkspace(
    root,
    async (options) => {
      calls++;
      if (calls === 1) {
        started();
        await cleaning;
      }
      return analyseFile(options.file);
    },
  );
  try {
    await writeFile(
      join(root, "main.pym"),
      "flow main() -> Unit { return unit; }",
    );
    const firstController = new AbortController();
    const first = agentWorkspace.run(
      workspace,
      { file: "main.pym" },
      firstController.signal,
    );
    await ready;
    await assert.rejects(
      agentWorkspace.run(
        workspace,
        { file: "main.pym" },
        new AbortController().signal,
      ),
      /Another analysis/,
    );
    firstController.abort();
    const retry = agentWorkspace
      .run(workspace, { file: "main.pym" }, new AbortController().signal)
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
    release();
    assert.equal((await first).report.session.state, "Cancelled");
    const result = await retry;
    assert.equal(result.error, undefined, String(result.error));
    assert.equal(calls, 2);
    assert.equal(result.value.report.session.state, "Completed");
  } finally {
    release();
    await agentWorkspace.close(workspace);
    await rm(root, { recursive: true, force: true });
  }
});

test("large project inventories page consistently while source and configuration change", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-large-inventory-"));
  let client;
  try {
    const names = Array.from(
      { length: 1000 },
      (_, i) => "component_".repeat(14) + String(i).padStart(4, "0") + ".pym",
    );
    for (let i = 0; i < names.length; i++)
      await writeFile(join(root, names[i]), `flow file${i}() -> Unit {}`);
    const assumption = "scope assumption ".repeat(3000);
    await mkdir(join(root, ".pymtheg"), { recursive: true });
    await writeFile(
      join(root, ".pymtheg/settings.json"),
      JSON.stringify({
        version: 1,
        scenarios: {
          large: {
            file: names[0],
            entry: "file0",
            scope: { domains: {}, assumptions: [assumption] },
          },
        },
      }),
    );
    client = new Client({ name: "inventory-acceptance", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const call = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      assert.ok(Buffer.byteLength(result.content[0].text) <= 262144);
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    const first = await call("project_info");
    assert.equal(first.totalFiles, 1000);
    assert.ok(first.files.length < 1000);
    assert.equal(first.configurationRequiresPaging, true);
    const paths = first.files.map((f) => f.path);
    let offset = first.nextOffset;
    await writeFile(join(root, names[0]), "flow changed() -> Unit {}");
    await writeFile(join(root, "new.pym"), "flow newFile() -> Unit {}");
    while (offset !== null) {
      const page = await call("project_info", {
        inventoryId: first.inventoryId,
        section: "files",
        offset,
      });
      assert.equal(page.totalFiles, 1000);
      paths.push(...page.files.map((f) => f.path));
      assert.ok(page.nextOffset === null || page.nextOffset > offset);
      offset = page.nextOffset;
    }
    assert.equal(paths.length, 1000);
    assert.equal(new Set(paths).size, 1000);
    assert.deepEqual(paths, names);
    const freshSource = await call("read_source", { file: names[0] });
    assert.equal(freshSource.lines[0], "flow changed() -> Unit {}");
    let config = "",
      characterOffset = 0,
      hash;
    for (;;) {
      const page = await call("project_info", {
        inventoryId: first.inventoryId,
        section: "configuration",
        offset: characterOffset,
      });
      config += page.text;
      hash = page.contentHash;
      if (page.nextOffset === null) break;
      characterOffset = page.nextOffset;
    }
    assert.equal(createHash("sha256").update(config).digest("hex"), hash);
    assert.equal(
      JSON.parse(config).scenarios.large.scope.assumptions[0],
      assumption,
    );
    const fresh = await call("project_info");
    assert.equal(fresh.totalFiles, 1001);
    assert.notEqual(fresh.inventoryId, first.inventoryId);
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});
