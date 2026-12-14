// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { analyseFile } from "../dist/analysis/index.js";
import { lower, initial, step, replay } from "../dist/behaviour/model.js";

// ---- domain-mcp
test("MCP preserves a source-mapped range counterexample and its trace after a corrected run", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-domain-agent-"));
  let client;
  const source =
    "machine Counter {\n state n: Nat in 0..2 = 0;\n event inc when true {\n  n = n + 1;\n }\n invariant small = n <= 2;\n}\n";
  try {
    await writeFile(join(root, "counter.pym"), source);
    client = new Client({ name: "range-evidence-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const call = async (name, arguments_) => {
      const answer = await client.callTool({ name, arguments: arguments_ });
      assert.equal(answer.isError, undefined, JSON.stringify(answer));
      return answer.structuredContent ?? JSON.parse(answer.content[0].text);
    };
    const run = await call("explore_behaviour", {
      file: "counter.pym",
      entry: "Counter",
      method: "simulate",
      maxSteps: 8,
      maxSamples: 100,
    });
    assert.equal(run.exitStatus, 1);
    const properties = await call("read_run", {
      runId: run.runId,
      section: "properties",
    });
    const domain = properties.items.find((p) =>
      p.propertyId.endsWith("/state-domains"),
    );
    assert.equal(domain.completion, "complete");
    assert.equal(domain.witnessValidation, "source_replayed");
    const findings = await call("read_run", {
      runId: run.runId,
      section: "findings",
    });
    const finding = findings.items.find((f) => f.code === "B011");
    assert.equal(finding.location.line, 4);
    assert.match(finding.nextStep, /guard/);
    assert.equal(finding.trace.propertyId, domain.propertyId);
    const trace = await call("read_run", {
      runId: run.runId,
      section: "trace",
      propertyId: finding.trace.propertyId,
    });
    assert.equal(trace.total, 4);
    assert.equal(finding.trace.total, trace.total);
    assert.deepEqual(
      trace.steps.slice(1).map((s) => s.operation),
      ["inc", "inc", "inc"],
    );
    assert.equal(String(trace.steps.at(-1).values.n), "3");
    const fixed = await call("explore_behaviour", {
      file: "counter.pym",
      buffers: { "counter.pym": source.replace("when true", "when n < 2") },
      entry: "Counter",
      method: "simulate",
      maxSteps: 8,
      maxSamples: 100,
    });
    assert.equal(fixed.exitStatus, 0);
    const retained = await call("read_run", {
      runId: run.runId,
      section: "trace",
      propertyId: domain.propertyId,
    });
    assert.deepEqual(retained.steps, trace.steps);
    const last = await call("read_trace_step", {
      runId: run.runId,
      propertyId: domain.propertyId,
      step: trace.total - 1,
    });
    assert.deepEqual(JSON.parse(last.text), trace.steps.at(-1));
    assert.equal(await readFile(join(root, "counter.pym"), "utf8"), source);
    // A new disk position changes staleness, never the recorded line or trace.
    await writeFile(join(root, "counter.pym"), "\n" + source);
    const stale = await call("read_run", {
      runId: run.runId,
      section: "findings",
    });
    assert.deepEqual(stale.summary.session.staleFiles, ["counter.pym"]);
    assert.deepEqual(stale.items, findings.items);
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});

// ---- domain-replay
const file = "/tmp/pym-domain-replay.pym";
function model(
  expression = "n + 1",
  initialValue = "0",
  invariant = "invariant small = n <= 2;",
) {
  const text = `machine Counter { state n: Int in 0..2 = ${initialValue}; event inc when true { n = ${expression}; } ${invariant} }`;
  const { ir } = analyseFile(file, () => {}, { buffers: { [file]: text } });
  const result = lower(ir, "Counter");
  assert.equal(result.kind, "supported");
  return result.model;
}
function trace(m, count) {
  const values = [{ values: initial(m.machine), event: -2 }];
  const event = m.events.find((e) => e.source === "inc");
  for (let i = 0; i < count; i++)
    values.push({
      values: step(m.machine, values.at(-1).values, "inc"),
      event: event.index,
    });
  return values;
}
test("a source-replayed final range violation keeps its event trace and exact assignment", () => {
  const m = model();
  const result = replay(m, trace(m, 3));
  assert.equal(result.valid, true, result.reason);
  assert.deepEqual(result.violated, ["small"]);
  assert.equal(result.domainViolations[0].state, "n");
  assert.equal(result.domainViolations[0].value, "3");
  assert.equal(result.domainViolations[0].minimum, "0");
  assert.equal(result.domainViolations[0].maximum, "2");
  assert.deepEqual(
    result.events.map((e) => e.operation),
    ["inc", "inc", "inc"],
  );
  assert.equal(result.domainViolations[0].span.file, file);
  assert.ok(result.domainViolations[0].span.start > m.machine.span.start);
});
test("lower overflow and a jump are valid domain counterexamples when the explicit invariant stays true", () => {
  for (const [expression, value] of [
    ["n - 1", "-1"],
    ["n + 10", "10"],
  ]) {
    const m = model(expression, "0", "invariant always = true;");
    const result = replay(m, trace(m, 1));
    assert.equal(result.valid, true, result.reason);
    assert.deepEqual(result.violated, []);
    assert.equal(result.domainViolations[0].value, value);
  }
});
test("invented final values and continuations after overflow remain invalid witnesses", () => {
  const m = model();
  const corrupted = trace(m, 3);
  corrupted.at(-1).values.n = 20n;
  assert.equal(replay(m, corrupted).valid, false);
  assert.equal(replay(m, trace(m, 4)).valid, false);
  assert.equal(
    replay(m, trace(m, 2)).valid,
    false,
    "A legal boundary is not a violation",
  );
});
