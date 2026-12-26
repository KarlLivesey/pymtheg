// SPDX-License-Identifier: MIT
// Editing operation contracts and resource lifecycles, and creating a machine:
// the rewrite itself, then the same previews through MCP and Studio HTTP.
// Previews never save source.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { analyseFile } from "../dist/analysis/index.js";
import {
  describeOperationContract,
  rewriteOperationContract,
} from "../dist/editing/operation-contract.js";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";

const file = "/tmp/operation-edit.pym";
const source = `// Keep the boundary notes.
op reserve(n: Nat) -> Nat bound n <= 10 stable
  requires n >= 0 // caller responsibility
  ensures result >= n
  cost calls exact n + 1 atomic;
flow caller() -> Unit { call reserve(0) as value; return unit; }
flow independent() -> Unit { return unit; }
`;
const model = (text = source) => {
  const checked = analyseFile(file, () => {}, { buffers: { [file]: text } });
  const symbol = [...checked.ir.symbols.values()].find((s) => s.kind === "op");
  const description = describeOperationContract(checked.ir, symbol.id);
  const edit = (next) =>
    rewriteOperationContract(
      checked.ir,
      symbol.id,
      next,
      description.sourceHash,
    );
  return { ...checked, id: symbol.id, d: description.definition, edit };
};
const errors = (m) =>
  m.report.diagnostics.filter((d) => d.severity === "error");
const callerCost = (m) =>
  m.report.results.find((x) => x.propertyId.includes("#caller/cost/calls"))
    .witnessOrDerivation.maximum;

test("an operation contract edit changes only its clauses and reaches callers", () => {
  const m = model();
  assert.deepEqual(errors(m), []);
  assert.equal(callerCost(m), "1");
  const result = m.edit({
    ...m.d,
    requires: ["n > 0"],
    costs: [{ metric: "calls", quality: "exact", expression: "n + 3" }],
  });
  assert.equal(
    result.text,
    source
      .replace("requires n >= 0", "requires (n > 0)")
      .replace("cost calls exact n + 1", "cost calls exact n + 3"),
  );
  const changed = model(result.text);
  assert.ok(changed.report.diagnostics.some((d) => d.code === "C004"));
  assert.equal(callerCost(changed), "3");
  assert.deepEqual(
    result.affected.map((x) => x.name),
    ["caller"],
  );
  assert.equal(result.affectedComplete, true);
  assert.deepEqual(m.edit(m.d).edits, []);

  // Removing clauses keeps notes; blank fields become explicit questions.
  const blank = m.edit({
    requires: [],
    ensures: [...m.d.ensures, ""],
    costs: [],
  });
  assert.ok(blank.text.includes("// caller responsibility"));
  assert.ok(
    blank.text.includes('ensures (unknown "Guarantee 2 is not decided")'),
  );
  assert.ok(blank.text.includes("bound n <= 10 stable"));
  assert.ok(!blank.text.includes("cost calls"));
  assert.ok(
    model(blank.text).report.results.some((r) => r.completion === "incomplete"),
  );
  const unknownCost = m.edit({
    ...m.d,
    costs: [{ metric: "calls", quality: "upper", expression: "" }],
  });
  assert.ok(
    unknownCost.text.includes(
      'cost calls upper unknown "Work count for calls is not decided"',
    ),
  );
});

test("removing an earlier clause keeps each surviving clause with its own note", () => {
  const m = model(`op reserve(n: Nat) -> Nat
  requires n >= 0 // first caller rule
  requires n <= 10 // bounded caller rule
  ensures result >= n // returned lower bound
  ensures result <= 10 // returned upper bound
  cost calls exact 1 // call budget
  cost bytes exact n // byte budget
  atomic;
`);
  const next = {
    requires: ["n < 10"],
    ensures: ["result <= 10"],
    costs: [{ metric: "bytes", quality: "exact", expression: "n + 1" }],
    origins: { requires: [1], ensures: [1], costs: [1] },
  };
  const { text } = m.edit(next);
  for (const kept of [
    "requires (n < 10) // bounded caller rule",
    "ensures result <= 10 // returned upper bound",
    "cost bytes exact n + 1 // byte budget",
    "Removed requires rule 1; retained original note: // first caller rule",
    "Removed Cost calls; retained original note: // call budget",
  ])
    assert.ok(text.includes(kept), kept);
  assert.deepEqual(errors(model(text)), []);
  assert.throws(
    () => m.edit({ ...next, origins: { ...next.origins, requires: [19] } }),
    /clause identities/,
  );
});

test("other operation metadata is left exactly as written", async () => {
  const protocol = await readFile("examples/mvp/task-protocol.pym", "utf8");
  const p = model(protocol);
  const edited = p.edit({
    ...p.d,
    costs: [{ metric: "calls", quality: "exact", expression: "2" }],
  });
  assert.equal(
    edited.text,
    protocol.replace("cost calls exact 1", "cost calls exact 2"),
  );
  const resources = `resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; } type Failure = Failed;
op receiver(take file: File) -> Result<Unit, Failure> effects(state.File) settles file on (Ok) cost calls exact 1;`;
  const r = model(resources);
  assert.ok(
    r
      .edit({ ...r.d, requires: ["true"] })
      .text.includes(
        "effects(state.File) settles file on (Ok) cost calls exact 1",
      ),
  );
});

test("stale, injected, oversized and note-erasing operation edits are refused", () => {
  const m = model();
  const withNote = model(
    source.replace("requires n >= 0", "requires (n // Keep this\n >= 0)"),
  );
  for (const [run, pattern] of [
    [() => rewriteOperationContract(m.ir, m.id, m.d, "old"), /source changed/],
    [
      () => describeOperationContract(m.ir, "missing#Type"),
      /external operation/,
    ],
    [
      () => m.edit({ ...m.d, requires: ["true; op injected() -> Unit;"] }),
      /one expression/,
    ],
    [() => m.edit({ ...m.d, ensures: Array(21).fill("true") }), /./],
    [
      () =>
        m.edit({
          ...m.d,
          costs: [
            { metric: "calls", quality: "exact", expression: "1" },
            { metric: "calls", quality: "upper", expression: "2" },
          ],
        }),
      /each work metric once/,
    ],
    [
      () => withNote.edit({ ...withNote.d, requires: ["n > 0"] }),
      /embedded comment.*Text/,
    ],
  ])
    assert.throws(run, pattern);
});

const project =
  "op reserve(n: Nat) -> Nat requires n >= 0 cost calls exact n + 1;\nflow caller() -> Unit budget calls <= 2 { call reserve(0) as value; return unit; }\n" +
  "resource File { states Open, Closed; initial Open; terminal Closed; Open -> Closed; }\nflow process(take f: File) -> Unit effects(state.File) { transition f -> Closed; return unit; }\n";
const stricter = (d) => ({
  ...d,
  requires: ["n > 0"],
  costs: [{ metric: "calls", quality: "exact", expression: "n + 3" }],
});

test("over MCP, agents preview operation, resource and machine edits and recheck them unsaved", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-design-mcp-"));
  let client;
  try {
    await writeFile(join(root, "main.pym"), project);
    client = new Client({ name: "design-edits", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const raw = (name, args) => client.callTool({ name, arguments: args });
    const call = async (name, args) => {
      const result = await raw(name, args);
      assert.equal(result.isError, undefined, JSON.stringify(result));
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    const recheck = async (text) => {
      const run = await call("check_design", {
        file: "main.pym",
        buffers: { "main.pym": text },
      });
      const findings = await call("read_run", {
        runId: run.runId,
        section: "findings",
      });
      return { run, codes: findings.items.map((d) => d.code) };
    };
    const { runId } = await call("check_design", { file: "main.pym" });

    const operation = await call("design_interface", {
      action: "operation",
      runId,
      symbolId: "main.pym#reserve",
    });
    assert.equal(operation.file, "main.pym");
    const malformed = await raw("design_interface", {
      action: "preview_operation",
      runId,
      symbolId: operation.symbolId,
      sourceHash: operation.sourceHash,
      edit: { requires: "not an array" },
    });
    assert.equal(malformed.isError, true);
    assert.match(malformed.content[0].text, /Invalid operation contract edit/);
    const opPreview = await call("design_interface", {
      action: "preview_operation",
      runId,
      symbolId: operation.symbolId,
      sourceHash: operation.sourceHash,
      edit: stricter(operation.definition),
    });
    assert.ok(opPreview.affected.some((d) => d.name === "caller"));
    const opCodes = (await recheck(opPreview.text)).codes;
    assert.ok(opCodes.includes("C004") && opCodes.includes("K002"));

    const resource = await call("design_interface", {
      action: "resource",
      runId,
      symbolId: "main.pym#File",
    });
    assert.equal(resource.definition.initial, "Open");
    const resPreview = await call("design_interface", {
      action: "preview_resource",
      runId,
      symbolId: resource.symbolId,
      sourceHash: resource.sourceHash,
      edit: { ...resource.definition, transitions: [] },
    });
    assert.ok(resPreview.affected.some((d) => d.name === "process"));
    assert.ok((await recheck(resPreview.text)).codes.includes("R002"));

    const context = await call("design_interface", {
      action: "creation",
      runId,
      file: "main.pym",
    });
    const machine = await call("design_interface", {
      action: "create",
      runId,
      file: "main.pym",
      sourceHash: context.sourceHash,
      edit: {
        kind: "machine",
        name: "Attempts",
        states: [
          { name: "count", type: "Nat", min: "0", max: "3", initial: "0" },
        ],
        events: [
          {
            name: "advance",
            guard: "",
            updates: [{ state: "count", value: "count + 1" }],
          },
        ],
        invariants: [{ name: "once", expression: "count <= 1" }],
      },
    });
    assert.match(
      machine.text,
      /unknown "When advance may happen is not decided"/,
    );
    const { run } = await recheck(machine.text);
    assert.equal(run.exitStatus, 2);
    assert.ok(run.results.unresolved > 0);
    assert.equal(await readFile(join(root, "main.pym"), "utf8"), project);
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("Studio HTTP previews are hash guarded, unsaved, and name a renamed operation", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-design-http-"));
  let app;
  try {
    await writeFile(join(root, "main.pym"), project);
    app = await startStudio({ path: root });
    const ready = new Promise((done) => {
      const off = studio.subscribe(app.service, (event) => {
        if (event.kind === "run" && event.run.status !== "running")
          (off(), done(event.run));
      });
    });
    await studio.start(app.service, {
      clientId: "design-http",
      revision: 0,
      file: "main.pym",
      buffers: {},
      kind: "check",
      entry: "caller",
      seed: "1",
      maxSteps: 5,
      maxSamples: 5,
    });
    const run = await ready;
    const symbol = (name) => run.symbols.find((s) => s.name === name).id;
    const request = (data) =>
      fetch(new URL("/api/interface", app.url), {
        method: "POST",
        headers: {
          Authorization: "Bearer " + app.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ runId: run.id, ...data }),
      });
    for (const [kind, name, edit] of [
      ["operation", "reserve", stricter],
      ["resource", "File", (d) => ({ ...d, transitions: [] })],
    ]) {
      const symbolId = symbol(name);
      const described = await request({ action: kind, symbolId });
      assert.equal(described.status, 200);
      const { definition, sourceHash } = await described.json();
      const preview = (hash, id = symbolId) =>
        request({
          action: `preview-${kind}`,
          symbolId: id,
          sourceHash: hash,
          edit: edit(definition),
        });
      assert.equal((await preview("stale")).status, 409, kind);
      const ok = await preview(sourceHash);
      assert.equal(ok.status, 200, kind);
      const change = await ok.json();
      assert.ok(change.affected.length, kind);
      assert.notEqual(change.text, project);
      if (kind !== "operation") continue;
      const missing = await preview(
        sourceHash,
        symbolId.replace(/#reserve$/, "#oldName"),
      );
      assert.equal(missing.status, 409);
      assert.match(await missing.text(), /oldName.*renamed or removed/);
    }
    assert.equal(await readFile(join(root, "main.pym"), "utf8"), project);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
