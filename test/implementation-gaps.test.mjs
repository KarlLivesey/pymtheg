// SPDX-License-Identifier: MIT
// Implementation links and the gaps they record.
import { test } from "node:test";
import assert from "node:assert/strict";
import { observeTypescript } from "../dist/implementation/typescript.js";
import { hash } from "../dist/shared/identity.js";
import {
  compareImplementation,
  implementationPage,
  readImplementation,
  retainObservation,
  bindImplementation,
} from "../dist/implementation/workspace.js";
import { graphPageSchema } from "../dist/implementation/protocol.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
} from "../dist/architecture/store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { implementationDraftsSchema } from "../dist/studio/implementation-draft.js";
import * as studio from "../dist/studio/service.js";
import * as recoveryStore from "../dist/studio/recovery.js";

const observe = (text) =>
  observeTypescript([{ path: "code.ts", text, hash: hash(text) }], {
    label: "Code",
    gitCommit: null,
    dirty: true,
  });
const original = observe("export function perform(): number { return 1; }");
const originalNode = original.nodes.find((n) => n.name === "perform");
function state({
  changedPlan = false,
  unknownPlan = false,
  text = "export function perform(): number { return 1; }",
  covered = true,
  stale = false,
} = {}) {
  const graph = observe(text);
  if (!covered) {
    graph.coverage.declarations = "partial";
    graph.files[0].coverage.declarations = "partial";
  }
  if (stale) graph.staleFiles = ["code.ts"];
  return {
    index: {
      id: "revision",
      entities: [
        {
          id: "plan:R",
          name: "Plan",
          kind: "requirement",
          contentHash: changedPlan ? "new" : "old",
          ...(unknownPlan ? { status: "source-snapshot-incomplete" } : {}),
        },
      ],
      edges: [],
    },
    documents: [],
    graph,
    bindings: [
      {
        planId: "plan:R",
        planHash: "old",
        nodeId: originalNode.id,
        sourceFile: "code.ts",
        declarationHash: originalNode.declarationHash,
        bodyHash: originalNode.bodyHash,
      },
    ],
  };
}

for (const [name, options, expected] of [
  [
    "plan changed and function deleted",
    { changedPlan: true, text: "export const other = 1;" },
    ["missing", "plan-changed"],
  ],
  [
    "incomplete plan and function deleted",
    { unknownPlan: true, text: "export const other = 1;" },
    ["missing", "unknown"],
  ],
  [
    "plan and body both changed",
    {
      changedPlan: true,
      text: "export function perform(): number { return 2; }",
    },
    ["plan-changed", "code-changed"],
  ],
  [
    "incomplete plan and body changed",
    {
      unknownPlan: true,
      text: "export function perform(): number { return 2; }",
    },
    ["unknown", "code-changed"],
  ],
  [
    "plan changed and deletion coverage unknown",
    { changedPlan: true, covered: false, text: "export const other = 1;" },
    ["unknown", "plan-changed"],
  ],
  [
    "plan changed and body replaced with stub",
    {
      changedPlan: true,
      text: 'export function perform(): number { throw new Error("Not implemented"); }',
    },
    ["plan-changed", "code-changed", "fail-fast"],
  ],
  [
    "stale observation and body changed",
    { stale: true, text: "export function perform(): number { return 2; }" },
    ["unknown", "code-changed"],
  ],
])
  test(`simultaneous gap conditions remain visible: ${name}`, () => {
    const current = state(options);
    const row = compareImplementation(current, current)[0];
    assert.deepEqual(row.statuses, expected);
    assert.deepEqual(row.codeLinks[0].statuses, expected);
    assert.equal(row.status, expected[0]);
    const page = implementationPage(current, current, {
      mode: "gaps",
      query: "",
      offset: 0,
      limit: 20,
    });
    const validated = graphPageSchema.parse({
      ...page,
      activeRevision: "revision",
    });
    assert.deepEqual(validated.items[0].statuses, expected);
    for (const condition of expected) assert.equal(page.counts[condition], 1);
    assert.equal(page.total, 1);
    if (expected.includes("missing")) assert.match(row.reason, /absent/);
    if (expected.includes("plan-changed"))
      assert.match(row.reason, /plan changed/);
    if (expected.includes("code-changed"))
      assert.match(row.reason, /code changed/);
  });

test("each link preserves its own conditions and the record aggregates every affected link", () => {
  const current = state({ changedPlan: true, text: "export const other = 1;" });
  current.bindings.push({
    ...current.bindings[0],
    nodeId: "not-covered",
    sourceFile: "outside.ts",
  });
  const row = compareImplementation(current, current)[0];
  assert.deepEqual(row.statuses, ["missing", "unknown", "plan-changed"]);
  assert.deepEqual(row.codeLinks[0].statuses, ["missing", "plan-changed"]);
  assert.deepEqual(row.codeLinks[1].statuses, ["unknown", "plan-changed"]);
});

test("administrative plan review updates preserve code intent while acceptance changes require review", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-plan-intent-"));
  let store;
  try {
    store = await openArchitectureStore(root);
    const item = {
      ...newPlanItem("P"),
      title: "Compute result",
      acceptance: "Return a positive number",
    };
    let saved = await saveStoreCheckpoint(store, "Plan", "fixture", [
      {
        path: "plan.json",
        text: JSON.stringify({ schema: "pymtheg.plan/v1", items: [item] }),
      },
    ]);
    const text = "export function result(): number { return 1; }",
      graph = observeTypescript([{ path: "code.ts", text, hash: hash(text) }], {
        label: "Code",
        gitCommit: null,
        dirty: true,
      });
    saved = await retainObservation(
      store,
      graph,
      saved.id,
      new AbortController().signal,
    );
    let state = await readImplementation(store),
      row = compareImplementation(state, state)[0];
    await bindImplementation(
      store,
      {
        revision: saved.id,
        planId: row.id,
        planHash: row.planHash,
        nodeId: graph.nodes.find((n) => n.name === "result").id,
        observationId: graph.snapshotId,
        note: "",
      },
      new AbortController().signal,
    );
    state = await readImplementation(store);
    const update = async (value) => {
      await saveStoreCheckpoint(
        store,
        "Update",
        "fixture",
        state.documents.map((d) =>
          d.path === "plan.json"
            ? {
                ...d,
                text: JSON.stringify({
                  schema: "pymtheg.plan/v1",
                  items: [value],
                }),
              }
            : d,
        ),
        undefined,
        state.index.id,
      );
      state = await readImplementation(store);
    };
    await update({
      ...item,
      status: "implemented",
      evidence: "Compiler checked",
      evidenceRevision: state.index.id,
    });
    assert.equal(compareImplementation(state, state)[0].status, "body-present");
    await update({ ...item, acceptance: "Return a negative number" });
    assert.equal(compareImplementation(state, state)[0].status, "plan-changed");
  } finally {
    if (store) closeArchitectureStore(store);
    await rm(root, { recursive: true, force: true });
  }
});

test("source baseline representation and review notes do not change intent, but new semantic expectations do", async () => {
  const { implementationPlanHashes } = await import(
    "../dist/implementation/plan-hash.js"
  );
  const expected = "1".repeat(64),
    changed = "2".repeat(64);
  const original = {
    title: "Receive data",
    acceptance: "One accepted input",
    sourceExpectations: { "source:data.pym#Input": expected },
  };
  const entity = {
    planning: {},
    document: "plan.json",
    pointer: [],
    contentHash: "raw",
  };
  const digest = (value) =>
    implementationPlanHashes([
      { path: "plan.json", text: JSON.stringify(value) },
    ])(entity);
  const reviewed = {
    ...original,
    status: "reviewed",
    evidence: "The same source was inspected",
    sourceRoots: {
      "source:main.pym#run": {
        expectations: original.sourceExpectations,
        hashes: { file: "different bytes" },
        precise: true,
      },
    },
  };
  assert.equal(digest(original), digest(reviewed));
  assert.notEqual(
    digest(original),
    digest({
      ...reviewed,
      sourceRoots: {
        ...reviewed.sourceRoots,
        "source:other.pym#run": {
          expectations: { "source:data.pym#Input": changed },
          hashes: {},
          precise: true,
        },
      },
    }),
  );
  const exact = (text) =>
    implementationPlanHashes([{ path: "plan.json", text }])(entity);
  assert.notEqual(
    exact('{"title":"Limit","budget":9007199254740992}'),
    exact('{"title":"Limit","budget":9007199254740993}'),
  );
});

test("retained design source and live drift agree across gaps, comparison and MCP", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-design-drift-"));
  let service = studio.createStudioService(root),
    client;
  const signal = new AbortController().signal;
  try {
    const source = "flow limit(qty: Nat) -> Bool { return qty <= 50; }";
    await writeFile(join(root, "limit.pym"), source);
    await writeFile(
      join(root, "limit.ts"),
      "export function limit(qty:number):boolean { return qty<=50; }",
    );
    let saved = await studio.savePlanItem(
      service,
      "",
      {
        ...newPlanItem("P"),
        title: "Limit quantity",
        links: [{ kind: "depends-on", target: "source:limit.pym#limit" }],
      },
      "Plan",
      signal,
    );
    await studio.observeImplementation(
      service,
      { files: ["limit.ts"], label: "Before", expectedRevision: saved.id },
      signal,
    );
    let page = await studio.implementationGraph(
      service,
      { mode: "gaps" },
      signal,
    );
    const node = (
      await studio.implementationGraph(service, { mode: "existing" }, signal)
    ).items[0];
    for (const id of ["plan:P", "source:limit.pym#limit"]) {
      page = await studio.implementationGraph(
        service,
        { mode: "gaps" },
        signal,
      );
      const row = page.items.find((r) => r.id === id);
      await studio.linkImplementation(
        service,
        {
          revision: page.activeRevision,
          planId: id,
          nodeId: node.id,
          planHash: row.planHash,
          observationId: page.observationId,
          note: "Review",
        },
        signal,
      );
    }
    page = await studio.implementationGraph(service, { mode: "gaps" }, signal);
    assert.ok(page.items.every((i) => !i.statuses.includes("design-changed")));
    await writeFile(join(root, "limit.pym"), source.replace("50", "40"));
    await writeFile(
      join(root, "limit.ts"),
      "export function limit(qty:number):boolean { return qty<=40; }",
    );
    await studio.observeImplementation(
      service,
      {
        files: ["limit.ts"],
        label: "After",
        expectedRevision: page.activeRevision,
      },
      signal,
    );
    page = await studio.implementationGraph(
      service,
      { mode: "gaps", detailId: "source:limit.pym#limit" },
      signal,
    );
    assert.match(page.detail.text, /qty <= 50/);
    assert.ok(!page.detail.text.includes('"kind"'));
    for (const id of ["plan:P", "source:limit.pym#limit"]) {
      const row = page.items.find((i) => i.id === id);
      assert.ok(row.statuses.includes("design-changed"));
      assert.ok(row.statuses.includes("code-changed"));
      const compared = await studio.implementationComparison(
        service,
        {
          planRevision: page.planRevision,
          codeRevision: page.codeRevision,
          planId: id,
          nodeId: node.id,
        },
        signal,
      );
      assert.ok(
        compared.design.issues.some((i) => i.kind === "changed-target"),
      );
      assert.match(compared.design.current[0].source, /qty <= 40/);
      if (id.startsWith("source:"))
        assert.match(compared.plan.text, /qty <= 50/);
    }
    await studio.close(service);
    service = null;
    client = new Client({ name: "design-drift", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [resolve("dist/cli/main.js"), "mcp", root],
        stderr: "pipe",
      }),
    );
    const result = await client.callTool({
      name: "read_implementation",
      arguments: { section: "graph", mode: "gaps" },
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    const live = result.structuredContent ?? JSON.parse(result.content[0].text);
    assert.ok(
      live.items
        .find((i) => i.id === "plan:P")
        .statuses.includes("design-changed"),
    );
  } finally {
    await client?.close();
    await (service && studio.close(service));
    await rm(root, { recursive: true, force: true });
  }
});

const draft = {
  planId: "R1",
  planName: "Send",
  planHash: "hash",
  planRevision: "plan",
  codeRevision: "code",
  observationId: "observation",
  nodeId: "main.ts#send",
  note: "Send once",
};
test("link draft recovery is bounded, per-record and never persists review approval", async () => {
  assert.equal(
    implementationDraftsSchema.safeParse([{ ...draft, reviewed: true }])
      .success,
    false,
  );
  assert.equal(
    implementationDraftsSchema.safeParse([draft, draft]).success,
    false,
  );
  assert.equal(
    implementationDraftsSchema.safeParse([{ ...draft, note: "x".repeat(2001) }])
      .success,
    false,
  );
  const root = await mkdtemp(join(tmpdir(), "pym-link-recovery-"));
  let store;
  try {
    store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, {
      drafts: [],
      context: {
        file: "",
        entry: "",
        tab: "",
        settings: {
          seed: "1",
          maxSteps: 10,
          maxSamples: 10,
          timeoutMs: 1000,
          scope: "",
        },
        implementationDrafts: [
          draft,
          { ...draft, planId: "R2", note: "Another plan" },
        ],
      },
    });
    recoveryStore.close(store);
    store = await recoveryStore.openRecoveryStore(root);
    assert.deepEqual(recoveryStore.read(store).context.implementationDrafts, [
      draft,
      { ...draft, planId: "R2", note: "Another plan" },
    ]);
  } finally {
    store && recoveryStore.close(store);
    await rm(root, { recursive: true, force: true });
  }
});
