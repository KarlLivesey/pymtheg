// SPDX-License-Identifier: MIT
// Creating declarations: imports of selected types, the Studio API and the
// MCP templates and type search. Previews never save source.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { analyseFile } from "../dist/analysis/index.js";
import { parse } from "../dist/language/parser.js";
import { createDeclaration } from "../dist/editing/declaration-authoring.js";
import { declarationTypeInventory } from "../dist/studio/declaration-type-inventory.js";
import { queryDeclarationTypes } from "../dist/studio/declaration-type-runner.js";
import { startStudio } from "../dist/studio/server.js";
import * as studio from "../dist/studio/service.js";

const home = "/tmp/pym-import-tests/main.pym";
const library = "/tmp/pym-import-tests/types/order.pym";
const other = "/tmp/pym-import-tests/types/other.pym";
const original =
  "// Keep this design exactly.\nflow keep() -> Unit { return unit; }\n";
const consume = (symbolId = library + "#Order") => ({
  kind: "component",
  signature: {
    name: "consume",
    inputs: [
      { name: "order", type: { kind: "named", name: "Order", symbolId } },
    ],
    output: "Unit",
    effects: [],
  },
});
const create = (files, request = consume()) => {
  const { ir } = analyseFile(home, () => {}, {
    buffers: { [home]: original, ...files },
    additionalEntries: Object.keys(files).filter((f) => f !== home),
  });
  const hash = ir.snapshot.sources.find((s) => s.file === home).hash;
  return createDeclaration(ir, home, request, hash);
};

test("a new declaration imports exactly the selected type and keeps the design", () => {
  const order = { [library]: "type Order = { id: Nat };" };
  const result = create(order);
  assert.match(result.text, /^import "\.\/types\/order.pym";/);
  assert.ok(result.text.includes(original));
  assert.match(result.text, /flow consume\(order: Order\)/);
  assert.match(result.notices.join("\n"), /whole-file imports/);

  const both = { ...order, [other]: "type Order = { ready: Bool };" };
  const picked = create(both, consume(other + "#Order")).text;
  assert.match(picked, /import "\.\/types\/other.pym"/);
  assert.doesNotMatch(picked, /types\/order.pym/);
  const byName = consume();
  delete byName.signature.inputs[0].type.symbolId;
  assert.throws(() => create(both, byName), /not uniquely available/);

  const imported = 'import "./types/order.pym";\n' + original;
  const reused = create({ ...order, [home]: imported }).text;
  assert.equal(reused.match(/import/g).length, 1);
  const bom = create({ ...order, [home]: "﻿" + original }).text;
  assert.ok(bom.startsWith('﻿import "./types/order.pym";'));
});

test("imports that would collide, cycle or bring in an incomplete type are refused", () => {
  for (const [text, pattern] of [
    [
      "type Order = { id: Nat }; flow keep() -> Unit { return unit; }",
      /keep.*ambiguous/,
    ],
    [
      "type Order = { id: Nat }; flow consume() -> Unit { return unit; }",
      /consume.*conflicts/,
    ],
    ['import "../main.pym"; type Order = { id: Nat };', /cycle/],
    ["type Order = { id: Missing };", /incomplete/],
    ["type Order<T> = { id: T };", /needs type arguments/],
  ])
    assert.throws(() => create({ [library]: text }), pattern, text);
});

test("type discovery marks damaged and duplicate sources apart from candidates", () => {
  const result = declarationTypeInventory("/tmp/types-proj", [
    {
      file: "duplicate.pym",
      text: "type A = { id: Nat }; type A = { id: Int };",
    },
    { file: "broken.pym", text: "type Broken = { id: Nat }; flow damaged(" },
    { file: "good.pym", text: "type Good = { id: NotYetDefined };" },
  ]);
  const status = (name) =>
    result.items.filter((t) => t.name === name).map((t) => t.status);
  assert.equal(result.complete, false);
  assert.deepEqual(status("Broken"), ["syntax-incomplete"]);
  assert.deepEqual(status("A"), ["duplicate", "duplicate"]);
  assert.deepEqual(status("Good"), ["candidate"]);
});

test("the type query worker is cancelled through its coordinator and cannot publish malformed output", async () => {
  const worker = (body) =>
    new URL(
      "data:text/javascript," +
        encodeURIComponent(
          `import {parentPort} from "node:worker_threads";${body}`,
        ),
    );
  // A worker that can never finish: only cancellation ends the query.
  const controller = new AbortController();
  await assert.rejects(
    queryDeclarationTypes(".", [], [], controller.signal, {
      workerURL: worker('parentPort.postMessage({kind:"ready"});while(true){}'),
      onReady: () => controller.abort(),
    }),
    /cancelled/,
  );
  await assert.rejects(
    queryDeclarationTypes(".", [], [], new AbortController().signal, {
      workerURL: worker("parentPort.postMessage({result:{items:[]}});"),
    }),
    /invalid|expected/i,
  );
});

test("Studio pages unimported types and refuses a preview after the type's source changed", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-type-api-"));
  const main =
    "type OrderBox<T> = { value: T }; flow keep(stock: Map<String, Nat>) -> Unit { return unit; }";
  let app;
  try {
    await mkdir(join(root, "types"));
    await writeFile(join(root, "main.pym"), main);
    await writeFile(join(root, "types/first.pym"), "type Order = { id: Nat };");
    await writeFile(
      join(root, "types/second.pym"),
      "type Order = { code: String };",
    );
    app = await startStudio({ path: root });
    const ready = new Promise((done) => {
      const off = studio.subscribe(app.service, (e) => {
        if (e.kind === "run" && e.run.status !== "running") (off(), done());
      });
    });
    const run = await studio.start(app.service, {
      clientId: "type-search",
      revision: 0,
      file: "main.pym",
      buffers: {},
      kind: "check",
      entry: "keep",
      seed: "42",
      maxSteps: 5,
      maxSamples: 5,
    });
    await ready;
    const post = (path, body) =>
      fetch(new URL(path, app.url), {
        method: "POST",
        headers: {
          Authorization: "Bearer " + app.token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    const request = (data) =>
      post("/api/declaration", { runId: run.id, file: "main.pym", ...data });
    const context = await (await request({ action: "context" })).json();
    assert.deepEqual(context.types, []);
    const first = await (
      await request({ action: "types", query: { query: "Order", limit: 1 } })
    ).json();
    assert.equal(first.total, 2);
    assert.equal(first.items[0].symbolId, "types/first.pym#Order");
    const [selected] = (
      await (
        await request({
          action: "types",
          query: { inventoryId: first.inventoryId, query: "Order", offset: 1 },
        })
      ).json()
    ).items;
    assert.equal(selected.symbolId, "types/second.pym#Order");
    const args = {
      action: "preview",
      sourceHash: context.sourceHash,
      declaration: consume(selected.symbolId),
      typeSelections: [
        {
          symbolId: selected.symbolId,
          file: selected.file,
          sourceHash: selected.sourceHash,
        },
      ],
    };
    const response = await request(args);
    assert.equal(response.status, 200, await response.clone().text());
    const preview = await response.json();
    assert.match(preview.text, /import "\.\/types\/second.pym"/);
    assert.equal(await readFile(join(root, "main.pym"), "utf8"), main);
    const imports = () =>
      post("/api/declaration/imports", {
        sources: preview.importedSources,
        buffers: {},
      });
    assert.equal((await imports()).status, 200);
    await writeFile(
      join(root, "types/second.pym"),
      "type Order = { changed: Bool };",
    );
    assert.equal((await imports()).status, 409);
    const stale = await request(args);
    assert.equal(stale.status, 409);
    assert.match(await stale.text(), /selected type source changed/);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("over MCP, agents fill every declaration template and use unsaved type buffers without writing files", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-templates-"));
  let client;
  try {
    await writeFile(join(root, "main.pym"), original);
    client = new Client({ name: "template-test", version: "1" });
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
    const run = await call("check_design", { file: "main.pym" });
    const at = { runId: run.runId, file: "main.pym" };
    const available = await call("design_interface", {
      action: "creation",
      ...at,
      limit: 1,
    });
    assert.deepEqual(
      available.declarationKinds.map((k) => k.kind),
      ["component", "operation", "type", "resource", "machine"],
    );
    for (const { kind } of available.declarationKinds) {
      const context = await call("design_interface", {
        action: "creation",
        ...at,
        declarationKind: kind,
        limit: 1,
      });
      assert.equal(context.template.schema, "pymtheg.declaration-template/v1");
      const create = (edit) =>
        raw("design_interface", {
          action: "create",
          ...at,
          sourceHash: context.sourceHash,
          edit,
        });
      const edit = context.template.edit;
      if (kind === "component") {
        const malformed = await create({ kind: "invalid" });
        assert.equal(malformed.isError, true);
        assert.match(malformed.content[0].text, /Invalid declaration edit/);
        edit.signature.name = "customName";
      } else if (kind === "operation") {
        Object.assign(edit.signature, {
          name: "customName",
          inputs: [{ name: "amount", type: "Nat" }],
          output: "Nat",
        });
        edit.requires = ["amount > 0"];
      } else if (kind === "type") {
        edit.definition.name = "CustomShape";
        const unfinished = structuredClone(edit);
        unfinished.definition.fields.push({
          name: "amount",
          type: { kind: "unselected" },
        });
        const refused = await create(unfinished);
        assert.equal(refused.isError, true);
        assert.match(JSON.stringify(refused.content), /amount.*choose what/);
      } else edit.name = "CustomName";
      const preview = await call("design_interface", {
        action: "create",
        ...at,
        sourceHash: context.sourceHash,
        edit,
      });
      assert.ok(preview.text.startsWith(original), kind);
      assert.deepEqual(parse("main.pym", preview.text).diagnostics, [], kind);
      assert.match(preview.text, /customName|CustomShape|CustomName/, kind);
      if (kind === "operation")
        assert.match(preview.text, /requires.*amount > 0/);
    }

    const types = "type Customer = { id: Nat };";
    const buffered = await call("check_design", {
      file: "main.pym",
      buffers: { "types.pym": types },
    });
    const context = await call("design_interface", {
      action: "creation",
      runId: buffered.runId,
      file: "main.pym",
    });
    const inventory = await call("design_interface", {
      action: "creation_types",
      runId: buffered.runId,
      query: "Customer",
    });
    const [selected] = inventory.items;
    assert.equal(selected.file, "types.pym");
    const request = consume(selected.symbolId);
    request.signature.inputs[0].type.name = "Customer";
    const preview = await call("design_interface", {
      action: "create",
      runId: buffered.runId,
      file: "main.pym",
      sourceHash: context.sourceHash,
      edit: request,
      typeSelections: [
        {
          file: selected.file,
          symbolId: selected.symbolId,
          sourceHash: selected.sourceHash,
        },
      ],
    });
    assert.match(preview.text, /import "\.\/types.pym"/);
    const checked = await call("check_design", {
      file: "main.pym",
      buffers: { "main.pym": preview.text, "types.pym": types },
    });
    assert.equal(checked.findings.errors, 0);
    assert.equal(await readFile(join(root, "main.pym"), "utf8"), original);
    await assert.rejects(readFile(join(root, "types.pym")), { code: "ENOENT" });
  } finally {
    await client?.close();
    await rm(root, { recursive: true, force: true });
  }
});
