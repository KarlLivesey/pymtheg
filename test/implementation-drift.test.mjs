// SPDX-License-Identifier: MIT
// Code drift: comparisons between retained versions and dependency changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  openArchitectureStore,
  closeArchitectureStore,
  saveStoreCheckpoint,
} from "../dist/architecture/store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { observeTypescript } from "../dist/implementation/typescript.js";
import { hash, json } from "../dist/shared/identity.js";
import {
  retainObservation,
  readImplementation,
  bindImplementation,
  compareImplementation,
  bindingsPath,
} from "../dist/implementation/workspace.js";
import { compareImplementationLink } from "../dist/implementation/comparison.js";
import { startStudio } from "../dist/studio/server.js";
import {
  dependencyHashes,
  dependencyChanges,
} from "../dist/implementation/dependencies.js";

const graph = (text) =>
  observeTypescript([{ path: "main.ts", text, hash: hash(text) }], {
    label: "Code",
    gitCommit: null,
    dirty: true,
  });
const before =
  "function close() {}\nfunction send() {}\nexport function run() { send(); close(); }\nexport function other() {}";
const after =
  "function close() {}\nfunction send() {}\nexport function run() { send(); send(); }\nexport function other() { send(); }";
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "pym-code-review-"));
  const store = await openArchitectureStore(root);
  const plan = await saveStoreCheckpoint(store, "Plan", "fixture", [
    {
      path: "plan.json",
      text: json({
        schema: "pymtheg.plan/v1",
        items: [
          {
            ...newPlanItem("R1"),
            title: "Send and clean up",
            acceptance: "one send and one close",
          },
        ],
      }),
    },
  ]);
  const code = await retainObservation(
    store,
    graph(before),
    plan.id,
    new AbortController().signal,
  );
  for (const name of ["run", "other"]) {
    const state = await readImplementation(store),
      row = compareImplementation(state, state)[0];
    await bindImplementation(
      store,
      {
        revision: state.index.id,
        planId: row.id,
        planHash: row.planHash,
        nodeId: state.graph.nodes.find((n) => n.name === name).id,
        observationId: state.graph.snapshotId,
        note: "Keep " + name,
      },
      new AbortController().signal,
    );
  }
  const linked = await readImplementation(store);
  await retainObservation(
    store,
    graph(after),
    linked.index.id,
    new AbortController().signal,
  );
  const state = await readImplementation(store);
  const query = {
    planRevision: state.index.id,
    codeRevision: state.index.id,
    planId: "plan:R1",
    nodeId: state.graph.nodes.find((n) => n.name === "run").id,
    offset: 0,
    limit: 20,
  };
  return { root, store, state, query, code };
}
test("compares exact retained source and repeated call sites; one review preserves the other warning", async () => {
  const f = await fixture();
  try {
    const baseline = await readImplementation(
      f.store,
      f.state.bindings[0].reviewedRevision,
    );
    const result = compareImplementationLink(
      f.state,
      f.state,
      baseline,
      f.query,
      null,
    );
    assert.match(
      result.source.entries
        .filter((e) => e.kind === "removed")
        .map((e) => e.text)
        .join("\n"),
      /close\(\)/,
    );
    assert.deepEqual(
      result.relationships.items.map((i) => [
        i.target,
        i.beforeCount,
        i.afterCount,
      ]),
      [
        ["close", 1, 0],
        ["send", 1, 2],
      ],
    );
    assert.equal(result.before.sourceHash, hash(before));
    assert.equal(result.after.sourceHash, hash(after));
    assert.equal(result.before.fileHash, result.before.sourceHash);
    assert.equal(result.after.fileHash, result.after.sourceHash);
    assert.equal(result.note, "Keep run");
    await bindImplementation(
      f.store,
      {
        revision: f.state.index.id,
        planId: f.query.planId,
        nodeId: f.query.nodeId,
        planHash: result.planHash,
        observationId: result.after.observationId,
        note: result.note,
      },
      new AbortController().signal,
    );
    const accepted = await readImplementation(f.store);
    const row = compareImplementation(accepted, accepted)[0];
    assert.equal(row.status, "code-changed");
    assert.equal(
      row.codeLinks.find((c) => c.nodeId === f.query.nodeId).status,
      "body-present",
    );
    assert.equal(
      row.codeLinks.find((c) => c.nodeId !== f.query.nodeId).status,
      "code-changed",
    );
    assert.equal(
      accepted.bindings.find((b) => b.nodeId === f.query.nodeId).note,
      "Keep run",
    );
    await assert.rejects(
      bindImplementation(
        f.store,
        {
          revision: f.state.index.id,
          planId: f.query.planId,
          nodeId: f.query.nodeId,
          planHash: result.planHash,
          observationId: result.after.observationId,
          note: result.note,
        },
        new AbortController().signal,
      ),
      /Architecture changed/,
    );
  } finally {
    closeArchitectureStore(f.store);
    await rm(f.root, { recursive: true, force: true });
  }
});
test("legacy, absent, inconsistent and stale baselines never report unchanged", async () => {
  const f = await fixture();
  try {
    for (const reason of [
      "Legacy link has no review checkpoint.",
      "Retained checkpoint is unavailable.",
    ]) {
      const result = compareImplementationLink(
        f.state,
        f.state,
        null,
        f.query,
        reason,
      );
      assert.equal(result.source, null);
      assert.equal(result.relationships, null);
      assert.equal(result.before.available, false);
      assert.equal(result.before.reason, reason);
      assert.equal(result.after.available, true);
    }
    const mismatched = compareImplementationLink(
      f.state,
      f.state,
      f.state,
      f.query,
      null,
    );
    assert.equal(mismatched.source, null);
    assert.match(mismatched.before.reason, /does not match/);
    const stale = {
      ...f.state,
      graph: { ...f.state.graph, staleFiles: ["main.ts"] },
    };
    assert.equal(
      compareImplementationLink(f.state, stale, null, f.query, "Unavailable")
        .after.available,
      false,
    );
    const missing = { ...f.state, graph: graph("export function moved() {}") };
    assert.match(
      compareImplementationLink(f.state, missing, null, f.query, "Unavailable")
        .after.reason,
      /absent/,
    );
  } finally {
    closeArchitectureStore(f.store);
    await rm(f.root, { recursive: true, force: true });
  }
});
test("comparison HTTP is read-only and retains explicit legacy limits", async () => {
  const f = await fixture();
  let app;
  try {
    const documents = f.state.documents.map((d) =>
      d.path === bindingsPath
        ? {
            ...d,
            text: json({
              schema: "pymtheg.implementation-links/v1",
              bindings: f.state.bindings.map((binding) => {
                const legacy = { ...binding };
                delete legacy.reviewedRevision;
                return legacy;
              }),
            }),
          }
        : d,
    );
    const legacy = await saveStoreCheckpoint(
      f.store,
      "Legacy links",
      "fixture",
      documents,
    );
    closeArchitectureStore(f.store);
    const db = join(f.root, ".pymtheg/shared/architecture.sqlite");
    const old = await readFile(db);
    app = await startStudio({ path: f.root });
    const query = {
      ...f.query,
      planRevision: legacy.id,
      codeRevision: legacy.id,
    };
    const response = await fetch(
      new URL("/api/implementation/compare", app.url),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + app.token,
        },
        body: JSON.stringify(query),
      },
    );
    // Use the same session token transport as the browser.
    assert.equal(response.status, 200, await response.clone().text());
    const result = await response.json();
    assert.equal(result.reviewAllowed, true);
    assert.equal(result.source, null);
    assert.match(result.before.reason, /legacy/i);
    assert.deepEqual(await readFile(db), old);
  } finally {
    await app?.close();
    try {
      closeArchitectureStore(f.store);
    } catch {
      /* already closed by the test */
    }
    await rm(f.root, { recursive: true, force: true });
  }
});

const observe = (text) =>
  observeTypescript([{ path: "a.ts", text, hash: hash(text) }], {
    label: "Dependencies",
    gitCommit: null,
    dirty: true,
  });
const source =
  "const MAX_FEE=5000; const UNRELATED=1; function fee(){return MAX_FEE} export function run(){return fee()}";
test("captured lexical and transitive dependencies detect constants and callees without unrelated-file noise", () => {
  const a = observe(source),
    original = dependencyHashes(a).get("a.ts#function:run");
  for (const replacement of [
    source.replace("5000", "6000"),
    source.replace("return MAX_FEE", "return MAX_FEE+1"),
  ]) {
    const b = observe(replacement);
    assert.notEqual(dependencyHashes(b).get("a.ts#function:run"), original);
    const changes = dependencyChanges(a, b, "a.ts#function:run");
    assert.equal(changes.available, true);
    assert.equal(changes.total, 1);
    assert.ok(changes.items[0].before);
    assert.ok(changes.items[0].after);
  }
  const unrelated = observe(source.replace("UNRELATED=1", "UNRELATED=2"));
  assert.equal(dependencyHashes(unrelated).get("a.ts#function:run"), original);
  const legacy = structuredClone(a);
  delete legacy.dependencyModel;
  assert.equal(dependencyHashes(legacy).size, 0);
  assert.equal(
    dependencyChanges(legacy, a, "a.ts#function:run").available,
    false,
  );
});
test("cyclic observed dependencies are stable under declaration reordering and propagate a changed peer", () => {
  const a = "function a(){return b()} ",
    b = "function b(){return a()} ";
  const first = dependencyHashes(observe(a + b)),
    second = dependencyHashes(observe(b + a));
  assert.deepEqual(first, second);
  const changed = dependencyHashes(observe(a + b.replace("a()", "a()+1")));
  assert.notEqual(first.get("a.ts#function:a"), changed.get("a.ts#function:a"));
});
test("dependency drift persists, compares actual retained source and clears only on explicit link review", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-dependency-review-"));
  let store;
  try {
    store = await openArchitectureStore(root);
    const initial = await saveStoreCheckpoint(store, "Plan", "fixture", [
      {
        path: "plan.json",
        text: json({
          schema: "pymtheg.plan/v1",
          items: [{ ...newPlanItem("R1"), title: "Fee cap" }],
        }),
      },
    ]);
    await retainObservation(
      store,
      observe(source),
      initial.id,
      new AbortController().signal,
    );
    let state = await readImplementation(store),
      row = compareImplementation(state, state)[0];
    const link = () => ({
      revision: state.index.id,
      planId: row.id,
      planHash: row.planHash,
      nodeId: "a.ts#function:run",
      observationId: state.graph.snapshotId,
      note: "Cap fee",
    });
    await bindImplementation(store, link(), new AbortController().signal);
    state = await readImplementation(store);
    const baseline = state;
    await retainObservation(
      store,
      observe(source.replace("5000", "6000")),
      state.index.id,
      new AbortController().signal,
    );
    state = await readImplementation(store);
    row = compareImplementation(state, state)[0];
    assert.deepEqual(row.statuses, ["dependency-changed"]);
    const comparison = compareImplementationLink(
      state,
      state,
      baseline,
      {
        planId: row.id,
        nodeId: "a.ts#function:run",
        planRevision: state.index.id,
        codeRevision: state.index.id,
        offset: 0,
        limit: 20,
      },
      null,
    );
    assert.equal(comparison.source.equal, true);
    assert.equal(comparison.dependencies.total, 1);
    assert.match(comparison.dependencies.items[0].before, /5000/);
    assert.match(comparison.dependencies.items[0].after, /6000/);
    await bindImplementation(store, link(), new AbortController().signal);
    state = await readImplementation(store);
    assert.deepEqual(compareImplementation(state, state)[0].statuses, [
      "body-present",
    ]);
  } finally {
    if (store) closeArchitectureStore(store);
    await rm(root, { recursive: true, force: true });
  }
});
