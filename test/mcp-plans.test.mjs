// SPDX-License-Identifier: MIT
// MCP plan reads: source comparison against an explicit plan, and the plans a
// proposed source change affects.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as sourceCatalogues from "../dist/studio/service-source-catalogue.js";

test("MCP source comparison uses an explicit plan and never treats an absent baseline as unchanged", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-mcp-source-plan-"));
  let service = studio.createStudioService(root),
    client;
  try {
    const source =
      "type Money = { cents: Nat }; type Order = { total: Money }; flow charge(order: Order) -> Bool { return order.total.cents > 0; }";
    await writeFile(join(root, "pay.pym"), source);
    const item = (id) => ({
      ...newPlanItem(id),
      title: id,
      links: [{ kind: "depends-on", target: "source:pay.pym#charge" }],
    });
    let saved = await studio.savePlanItem(
      service,
      "",
      item("A"),
      "A",
      new AbortController().signal,
    );
    saved = await studio.savePlanItem(
      service,
      saved.id,
      item("B"),
      "B",
      new AbortController().signal,
    );
    await writeFile(
      join(root, "pay.pym"),
      source.replace("cents: Nat", "cents: Int"),
    );
    const a = await queries.architectureRecord(
      service.architecture,
      saved.id,
      "plan:A",
    );
    const capture = await sourceCatalogues.page(
      service.sources,
      {},
      new AbortController().signal,
    );
    saved = await studio.savePlanItem(
      service,
      saved.id,
      { ...a.data, sourceReviewSnapshot: capture.snapshotId },
      "Review A",
      new AbortController().signal,
      { document: a.entity.document, originalId: "A" },
    );
    await studio.close(service);
    service = null;
    client = new Client({ name: "source-plan-test", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const call = async (args) => {
      const result = await client.callTool({
        name: "read_architecture",
        arguments: args,
      });
      assert.equal(result.isError, undefined, JSON.stringify(result));
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    const standalone = await call({
      section: "source_contract",
      id: "source:pay.pym#charge",
    });
    assert.equal(standalone.changedDependencies, null);
    assert.match(standalone.comparisonReason, /No plan baseline/);
    const old = await call({
      section: "source_contract",
      id: "source:pay.pym#charge",
      planId: "plan:B",
    });
    assert.deepEqual(old.changedDependencies, ["source:pay.pym#Money"]);
    assert.deepEqual(old.dependencyPaths, [
      {
        target: "source:pay.pym#Money",
        via: [
          "source:pay.pym#charge",
          "source:pay.pym#Order",
          "source:pay.pym#Money",
        ],
        truncated: false,
      },
    ]);
    assert.equal(old.recordedAtReview, true);
    const record = await call({ section: "record", id: "plan:B" });
    assert.equal(Object.hasOwn(record.entity, "searchText"), false);
    const reviewed = await call({
      section: "source_contract",
      id: "source:pay.pym#charge",
      planId: "plan:A",
    });
    assert.deepEqual(reviewed.changedDependencies, []);
    // A hand edit removing A's recorded expectations is read: the design
    // folder is checked before the comparison.
    const aFile = join(root, ".pymtheg/design/plan/records/A.json");
    const aRecord = JSON.parse(await readFile(aFile, "utf8"));
    assert.ok(aRecord.sourceExpectations);
    delete aRecord.sourceExpectations;
    delete aRecord.sourceRoots;
    await writeFile(aFile, JSON.stringify(aRecord, null, 2) + "\n");
    const edited = await call({
      section: "source_contract",
      id: "source:pay.pym#charge",
      planId: "plan:A",
    });
    assert.match(edited.comparisonReason, /no recorded expectation/);
    const missing = await call({
      section: "source_contract",
      id: "source:pay.pym#absent",
    });
    assert.equal(missing.current, null);
    assert.equal(missing.complete, false);
    assert.equal(missing.changedDependencies, null);
  } finally {
    await client?.close();
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});

const call = async (c, name, args) => {
  const r = await c.callTool({ name, arguments: args });
  assert.equal(r.isError, undefined, JSON.stringify(r));
  return r.structuredContent ?? JSON.parse(r.content[0].text);
};
test("agent checks report affected plans against the proposed source and preserve uninspected scope", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-agent-plan-impact-"));
  let client, service;
  const source =
    "type Input = { count: Nat }; flow execute(input: Input) -> Unit { return unit; }";
  try {
    await writeFile(join(root, "main.pym"), source);
    await writeFile(
      join(root, "other.pym"),
      "flow other() -> Unit { return unit; }",
    );
    await writeFile(join(root, "types.pym"), "type Work = { n: Nat };");
    service = studio.createStudioService(root);
    const first = await studio.savePlanItem(
      service,
      "",
      {
        ...newPlanItem("A"),
        title: "Run a request",
        acceptance: "Receives a count",
        links: [{ kind: "depends-on", target: "source:main.pym#execute" }],
      },
      "Plan",
      new AbortController().signal,
    );
    await studio.savePlanItem(
      service,
      first.id,
      {
        ...newPlanItem("B"),
        title: "Independent work",
        acceptance: "Separate",
        links: [
          { kind: "depends-on", target: "source:other.pym#other" },
          { kind: "depends-on", target: "source:types.pym#Work" },
        ],
      },
      "Independent",
      new AbortController().signal,
    );
    await studio.close(service);
    service = null;
    client = new Client({ name: "plan-impact", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const search = await call(client, "read_architecture", {
      section: "search",
      query: "Run a request",
    });
    assert.equal(search.recordMatches[0].id, "plan:A");
    const changed = await call(client, "check_design", {
      file: "main.pym",
      checkScope: "entry",
      buffers: { "main.pym": source.replace("count: Nat", "count: String") },
    });
    // A run names the planning records linked to what it verified: a check
    // the records on its files, a verification those on its entry.
    const other = await call(client, "explore_behaviour", {
      file: "other.pym",
      entry: "other",
      method: "verify",
    });
    // Only what completed results are about, however the entry is named:
    // a verification by the first reply's entry ID, an entry no run
    // supports, and a check of an emptied file.
    const execute = await call(client, "explore_behaviour", {
      file: "main.pym",
      entry: "execute",
      method: "verify",
    });
    assert.equal(execute.session.entry, "main.pym#execute");
    const byId = await call(client, "explore_behaviour", {
      file: "main.pym",
      entry: execute.session.entry,
      method: "verify",
    });
    const unsupported = await call(client, "explore_behaviour", {
      file: "types.pym",
      entry: "Work",
      method: "verify",
    });
    const emptied = await call(client, "check_design", {
      file: "main.pym",
      checkScope: "entry",
      buffers: { "main.pym": "" },
    });
    assert.deepEqual(
      [
        changed.verifiedRecords,
        other.verifiedRecords,
        execute.verifiedRecords,
        byId.verifiedRecords,
        unsupported.verifiedRecords,
        emptied.verifiedRecords,
      ],
      [["plan:A"], ["plan:B"], ["plan:A"], ["plan:A"], [], []],
    );
    assert.equal(changed.planImpact.affectedPlanCount, 1);
    assert.equal(changed.planImpact.outsideScopePlanCount, 1);
    assert.equal(changed.planImpact.items[0].planId, "plan:A");
    assert.equal(changed.planImpact.items[0].kind, "changed-target");
    const details = await call(client, "read_run", {
      runId: changed.runId,
      section: "plan_impact",
    });
    assert.equal(details.items[0].planId, "plan:A");
    const formatting = await call(client, "check_design", {
      file: "main.pym",
      checkScope: "entry",
      buffers: { "main.pym": "// only a comment\n" + source },
    });
    assert.equal(formatting.planImpact.affectedPlanCount, 0);
    const retained = await call(client, "read_run", {
      runId: changed.runId,
      section: "plan_impact",
    });
    assert.equal(retained.architectureRevision, details.architectureRevision);
    assert.deepEqual(retained.items, details.items);
    assert.equal(await readFile(join(root, "main.pym"), "utf8"), source);
  } finally {
    await client?.close();
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});
