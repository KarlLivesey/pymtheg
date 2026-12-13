// SPDX-License-Identifier: MIT
// MCP design authoring: recipes, interface previews, type pages and architecture reads.
import test from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
async function fixture(fn, modern = false, plugins = []) {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-"));
  const original =
    "op save(value: Nat) -> Unit; flow main() -> Unit { call save(true); }";
  await writeFile(join(root, "main.pym"), original);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      resolve("dist/cli/main.js"),
      "mcp",
      root,
      ...plugins.flatMap((p) => ["--plugin", p]),
    ],
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr?.on("data", (b) => {
    stderr += b;
  });
  const client = new Client(
    { name: "pym-acceptance", version: "1.0" },
    modern ? { versionNegotiation: { mode: { pin: "2026-07-28" } } } : {},
  );
  // The server process's own close, held from the moment it starts: the
  // client may give up on it (close() stops waiting after a while, and a
  // failed connect clears it), but its files are written until it closes.
  let gone;
  const start = transport.start.bind(transport);
  transport.start = async () => {
    await start();
    const child = transport._process;
    assert.ok(child, "the SDK's stdio transport keeps its child as _process");
    gone = new Promise((done) => child.once("close", done));
  };
  try {
    await client.connect(transport);
    await fn(client, root, original);
    assert.equal(stderr, "");
  } finally {
    await client.close();
    await gone;
    await rm(root, { recursive: true, force: true });
  }
}
const call = async (c, name, args = {}) => {
  const result = await c.callTool({ name, arguments: args });
  assert.equal(result.isError, undefined, JSON.stringify(result));
  return result.structuredContent ?? JSON.parse(result.content[0].text);
};

test("one MCP session: a recipe's actual returned value; virtual files and imports create nothing; standalone shape previews show affected callers; rich interfaces and malformed shapes; reused project types and body-preserving edits; create-only declarations; retained architecture documents; a thousand types paged, then an edit previewed with reverse callers", async () =>
  fixture(async (client, root, original) => {
    // agents can start from a recipe and see an actual returned value.
    {
      const list = await call(client, "design_recipe");
      assert.ok(list.recipes.some((r) => r.id === "retry"));
      const recipe = await call(client, "design_recipe", {
        action: "generate",
        recipe: "decision",
      });
      const checked = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": recipe.source },
      });
      const trial = await call(client, "try_inputs", {
        runId: checked.runId,
        entry: "main",
        inputs: { age: "17" },
      });
      assert.equal(trial.result.completion, "complete");
      assert.equal(trial.result.output, false);
    }
    // agents can check new virtual source files and imports without creating files or folders.
    {
      const report = await call(client, "check_design", {
        file: "planned/main.pym",
        checkScope: "entry",
        buffers: {
          "planned/main.pym":
            'import "./types.pym"; flow decide(input: Input) -> Bool { return input.allowed; }',
          "planned/types.pym":
            "type Input = { allowed: Bool }; flow decide(input: Input) -> Bool { return false; }",
        },
      });
      assert.equal(report.findings.errors, 0);
      assert.ok(report.usedUnsavedBuffers.includes("planned/main.pym"));
      const ambiguous = await call(client, "try_inputs", {
        runId: report.runId,
        entry: "decide",
        inputs: { input: { allowed: true } },
      });
      assert.equal(ambiguous.result.completion, "unsupported");
      const choices = ambiguous.result.entryChoices.toSorted();
      assert.deepEqual(choices, [
        "planned/main.pym#decide",
        "planned/types.pym#decide",
      ]);
      const tried = await call(client, "try_inputs", {
        runId: report.runId,
        entry: choices[0],
        inputs: { input: { allowed: true } },
      });
      assert.equal(tried.result.output, true);
      await assert.rejects(readFile(join(root, "planned", "main.pym")), {
        code: "ENOENT",
      });
      const missing = await client.callTool({
        name: "check_design",
        arguments: {
          file: "not-supplied.pym",
          buffers: { "other.pym": "flow other() -> Unit {}" },
        },
      });
      assert.equal(missing.isError, true);
    }
    // agents preview standalone shape changes, see affected callers and retain source.
    {
      const main =
        'import "types.pym"; flow create() -> Request { return Request { id: 1 }; }';
      // Interfaces and implementations sit beside the shared types.
      const types =
        "type Request = { id: Nat }; interface Sized { op size() -> Nat; } impl Sized for Request { op size() -> Nat; }";
      const checked = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": main, "types.pym": types },
      });
      assert.equal(checked.session.state, "Completed");
      assert.equal(checked.findings.errors, 0);
      await call(client, "emit_scaffold", {
        runId: checked.runId,
        target: "typescript",
      });
      const type = await call(client, "design_interface", {
        action: "type",
        runId: checked.runId,
        symbolId: "types.pym#Request",
      });
      const preview = await call(client, "design_interface", {
        action: "preview_type",
        runId: checked.runId,
        symbolId: type.symbolId,
        sourceHash: type.sourceHash,
        edit: {
          ...type.definition,
          fields: [
            ...type.definition.fields,
            { name: "label", type: "String" },
          ],
        },
      });
      assert.equal(preview.files[0].file, "types.pym");
      assert.ok(preview.affected.some((entry) => entry.name === "create"));
      const changed = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": main, "types.pym": preview.text },
      });
      assert.ok(changed.findings.errors > 0);
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), original);
      await assert.rejects(readFile(join(root, "types.pym")), {
        code: "ENOENT",
      });
    }
    // MCP builds rich interfaces and rejects malformed type shapes without saving.
    {
      const recipe = await call(client, "design_recipe", {
        action: "generate",
        recipe: "component",
        options: {
          name: "quote",
          inputs: [
            {
              name: "items",
              type: {
                kind: "list",
                element: {
                  kind: "record",
                  name: "Item",
                  fields: [{ name: "sku", type: "String" }],
                },
              },
            },
          ],
          output: {
            kind: "result",
            ok: "Nat",
            error: {
              kind: "choice",
              name: "Failure",
              variants: [{ name: "Unavailable" }],
            },
          },
          effects: [{ kind: "remote", target: "Pricing" }],
        },
      });
      assert.match(recipe.source, /items: List<Item>/);
      assert.match(recipe.source, /Result<Nat, Failure>/);
      assert.match(recipe.source, /effects\(remote.Pricing\)/);
      const checked = await call(client, "check_design", {
        file: "new-quote.pym",
        checkScope: "entry",
        buffers: { "new-quote.pym": recipe.source },
      });
      assert.equal(checked.findings.errors, 0);
      const malformed = await client.callTool({
        name: "design_recipe",
        arguments: {
          action: "generate",
          recipe: "component",
          options: { output: { kind: "list", element: 5 } },
        },
      });
      assert.equal(malformed.isError, true);
    }
    // MCP reuses checked project types with explicit imports and previews body-preserving edits.
    {
      const source =
        "type Customer = {name:String};\nflow quote(customer: Customer) -> Bool { return true; }";
      const checked = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": source },
      });
      const types = await call(client, "design_interface", {
        action: "types",
        runId: checked.runId,
      });
      assert.equal(types.types[0].name, "Customer");
      const generated = await call(client, "design_recipe", {
        action: "generate",
        recipe: "component",
        contextRunId: checked.runId,
        file: "new.pym",
        options: {
          name: "newQuote",
          inputs: [
            {
              name: "customer",
              type: {
                kind: "named",
                name: "Customer",
                symbolId: types.types[0].symbolId,
              },
            },
          ],
          output: "Bool",
        },
      });
      assert.match(generated.source, /import "\.\/main.pym";/);
      assert.doesNotMatch(generated.source, /type Customer/);
      const verify = await call(client, "check_design", {
        file: "new.pym",
        buffers: { "main.pym": source, "new.pym": generated.source },
      });
      assert.equal(verify.findings.errors, 0);
      const d = await call(client, "design_interface", {
        action: "describe",
        runId: checked.runId,
        symbolId: join(root, "main.pym") + "#quote",
      });
      const preview = await call(client, "design_interface", {
        action: "preview",
        runId: checked.runId,
        symbolId: d.symbolId,
        sourceHash: d.sourceHash,
        edit: { ...d, inputs: [...d.inputs, { name: "urgent", type: "Bool" }] },
      });
      assert.match(preview.text, /urgent: Bool/);
      assert.match(preview.text, /return true;/);
      const updated = await call(client, "check_design", {
        file: "main.pym",
        buffers: {
          "main.pym": source.replace("return true;", "return false;"),
        },
      });
      const resumed = await call(client, "design_interface", {
        action: "resume",
        runId: updated.runId,
        draft: {
          file: "main.pym",
          symbolId: d.symbolId,
          snapshotId: d.snapshotId,
          edit: {
            ...d,
            inputs: [...d.inputs, { name: "urgent", type: "Bool" }],
          },
          baseline: { signature: d, headerHash: d.headerHash, types: [] },
        },
      });
      assert.deepEqual(resumed.conflicts, []);
      const updatedPreview = await call(client, "design_interface", {
        action: "preview",
        runId: updated.runId,
        symbolId: d.symbolId,
        sourceHash: resumed.description.sourceHash,
        edit: resumed.draft.edit,
      });
      assert.match(updatedPreview.text, /return false;/);
      assert.match(updatedPreview.text, /urgent: Bool/);
      assert.equal(
        await readFile(join(root, "main.pym"), "utf8"),
        "op save(value: Nat) -> Unit; flow main() -> Unit { call save(true); }",
      );
    }
    // agents preview create-only declarations from checked source, including virtual files.
    {
      const checked = await call(client, "check_design", {
        file: "new.pym",
        buffers: { "new.pym": "flow main() -> Unit { return unit; }" },
      });
      const context = await call(client, "design_interface", {
        action: "creation",
        runId: checked.runId,
        file: "new.pym",
      });
      assert.equal(context.file, "new.pym");
      const preview = await call(client, "design_interface", {
        action: "create",
        runId: checked.runId,
        file: "new.pym",
        sourceHash: context.sourceHash,
        edit: {
          kind: "resource",
          name: "File",
          states: ["Open", "Closed"],
          initial: "Open",
          terminal: ["Closed"],
          transitions: [{ from: "Open", to: "Closed" }],
        },
      });
      assert.match(preview.text, /resource File/);
      assert.equal(preview.affectedComplete, false);
      const next = await call(client, "check_design", {
        file: "new.pym",
        buffers: { "new.pym": preview.text },
      });
      assert.equal(next.findings.errors, 0);
      await assert.rejects(readFile(join(root, "new.pym")), { code: "ENOENT" });
      assert.equal(await readFile(join(root, "main.pym"), "utf8"), original);
    }
    // agents can inspect retained architecture and page its complete documents.
    {
      const {
        openArchitectureStore,
        closeArchitectureStore,
        saveStoreCheckpoint,
      } = await import("../dist/architecture/store.js");
      const store = await openArchitectureStore(root);
      const text = JSON.stringify({
        schema: "pymtheg.plan/v1",
        items: [
          {
            id: "durable",
            kind: "requirement",
            title: "Retain acknowledged writes",
            owner: "store",
            status: "proposed",
            detail: "Acknowledge after durable storage",
            acceptance: "Read after restart",
            evidence: "",
            evidenceRevision: "",
            links: [],
          },
        ],
      });
      const revision = (
        await saveStoreCheckpoint(store, "Design", "test", [
          { path: "plan.json", text },
        ])
      ).id;
      closeArchitectureStore(store);
      const summary = await call(client, "read_architecture");
      assert.equal(summary.revision, revision);
      const records = await call(client, "read_architecture", {
        section: "records",
        owner: "store",
      });
      assert.ok(records.items.some((e) => e.id === "plan:durable"));
      const document = await call(client, "read_architecture", {
        section: "document",
        path: "plan.json",
      });
      assert.equal(document.text, text);
      assert.match(document.boundary, /not semantic verification/);
    }
    // MCP pages a thousand types and callable IDs, then previews an edit with reverse callers.
    {
      const source =
        Array.from(
          { length: 1000 },
          (_, i) => `type Item${i} = {value: Nat};`,
        ).join("\n") + "\nflow calculate(x: Item0) -> Nat {return x.value;}";
      await writeFile(join(root, "types.pym"), source);
      await writeFile(
        join(root, "consumer.pym"),
        'import "types.pym"; flow consumer(x: Item0) -> Nat { call calculate(x) as n; return n; }',
      );
      const checked = await call(client, "check_design", { file: "types.pym" });
      let offset = 0,
        ids = [];
      do {
        const page = await call(client, "design_interface", {
          action: "types",
          runId: checked.runId,
          offset,
          limit: 100,
        });
        assert.equal(page.total, 1000);
        assert.ok(page.types.length <= 100);
        assert.ok(Buffer.byteLength(JSON.stringify(page)) < 262144);
        ids.push(...page.types.map((t) => t.symbolId));
        offset = page.nextOffset;
      } while (offset !== null);
      assert.equal(new Set(ids).size, 1000);
      const creation = await call(client, "design_interface", {
        action: "creation",
        runId: checked.runId,
        offset: 975,
        limit: 25,
      });
      assert.equal(creation.total, 1000);
      assert.equal(creation.types.length, 25);
      assert.equal(creation.nextOffset, null);
      assert.equal(typeof creation.sourceHash, "string");
      const found = await call(client, "design_interface", {
        action: "symbols",
        runId: checked.runId,
        query: "calculate",
      });
      assert.equal(found.symbols.length, 1);
      const symbolId = found.symbols[0].symbolId;
      const description = await call(client, "design_interface", {
        action: "describe",
        runId: checked.runId,
        symbolId,
      });
      assert.equal(description.typeCount, 1000);
      assert.equal(description.types, undefined);
      const selected = await call(client, "design_interface", {
        action: "types",
        runId: checked.runId,
        query: "Item999",
      });
      assert.equal(selected.total, 1);
      const detail = await call(client, "design_interface", {
        action: "type",
        runId: checked.runId,
        symbolId: selected.types[0].symbolId,
      });
      assert.equal(detail.definition.fields[0].name, "value");
      const preview = await call(client, "design_interface", {
        action: "preview",
        runId: checked.runId,
        symbolId,
        sourceHash: description.sourceHash,
        edit: { ...description, name: "count" },
      });
      assert.ok(preview.affected.some((a) => a.name === "consumer"));
      const broken = await call(client, "check_design", {
        file: "types.pym",
        buffers: { "types.pym": preview.text },
      });
      const findings = await call(client, "read_run", {
        runId: broken.runId,
        section: "consumer_findings",
      });
      assert.ok(
        findings.items.some((f) => JSON.stringify(f).includes("consumer.pym")),
      );
      assert.equal(await readFile(join(root, "types.pym"), "utf8"), source);
    }
  }));

test("agents can emit only the extra targets explicitly pinned at launch", () =>
  fixture(
    async (client) => {
      const info = await call(client, "project_info");
      assert.ok(info.capabilities.scaffolds.includes("javascript"));
      const checked = await call(client, "check_design", {
        file: "main.pym",
        buffers: { "main.pym": "flow main() -> Bool { return true; }" },
      });
      const emitted = await call(client, "emit_scaffold", {
        runId: checked.runId,
        target: "javascript",
      });
      assert.equal(emitted.implementation, "fail-fast");
      assert.match(emitted.source, /throw new Error/);
      const empty = await call(client, "emit_scaffold", {
        runId: checked.runId,
        target: "javascript",
        body: "empty",
      });
      assert.equal(empty.implementation, "empty");
      const denied = await client.callTool({
        name: "emit_scaffold",
        arguments: {
          runId: checked.runId,
          target: "arbitrary",
          plugin: "/tmp/other.mjs",
        },
      });
      assert.equal(denied.isError, true);
    },
    false,
    ["javascript=" + resolve("examples/plugins/javascript.mjs")],
  ));

test("interface search ignores workspace names and relative IDs survive opening the same design elsewhere", async () => {
  const ids = [];
  for (let i = 0; i < 2; i++)
    await fixture(async (client, root) => {
      await writeFile(
        join(root, "main.pym"),
        "type Order = {id: Nat}; op ship(order: Order) -> Unit;",
      );
      const checked = await call(client, "check_design", { file: "main.pym" });
      const noise = await call(client, "design_interface", {
        action: "types",
        runId: checked.runId,
        query: root.split("/").at(-1),
      });
      assert.equal(noise.total, 0);
      const selected = await call(client, "design_interface", {
        action: "types",
        runId: checked.runId,
        query: "Order",
      });
      assert.equal(selected.total, 1);
      assert.equal(selected.types[0].symbolId, "main.pym#Order");
      assert.equal(selected.types[0].file, "main.pym");
      const symbols = await call(client, "design_interface", {
        action: "symbols",
        runId: checked.runId,
        query: "ship",
      });
      ids.push(symbols.symbols[0].symbolId);
      const described = await call(client, "design_interface", {
        action: "describe",
        runId: checked.runId,
        symbolId: "main.pym#ship",
      });
      assert.equal(described.inputs[0].type.symbolId, "main.pym#Order");
      const preview = await call(client, "design_interface", {
        action: "preview",
        runId: checked.runId,
        symbolId: described.symbolId,
        sourceHash: described.sourceHash,
        edit: { ...described, name: "dispatch" },
      });
      assert.equal(preview.file, "main.pym");
      assert.match(preview.text, /op dispatch/);
    });
  assert.deepEqual(ids, ["main.pym#ship", "main.pym#ship"]);
});
