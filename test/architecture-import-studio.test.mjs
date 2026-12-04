// SPDX-License-Identifier: MIT
// Importing design documents through Studio.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { StudioService } from "../dist/studio/service.js";
import { newPlanItem } from "../dist/architecture/planning.js";

const signal = new AbortController().signal;
const planPath = "architecture/plan.json";
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-import-studio-")),
    open = [];
  try {
    await run(root, (path = root) => {
      const app = new StudioService(path);
      open.push(app);
      return app;
    });
  } finally {
    for (const app of open) await app.close();
    await rm(root, { recursive: true, force: true });
  }
}
const textOf = async (app, revision, path) =>
  (await app.architectureDocument(revision, path)).text;
const head = async (app) => (await app.architectureOverview()).index;
const keep = (conflict, choice) => ({
  resolutions: [
    {
      path: conflict.path,
      localHash: conflict.localHash,
      incomingHash: conflict.incomingHash,
      choice,
    },
  ],
});

test("import preview writes nothing; only the reviewed, current preview commits", () =>
  inRoot(async (root, studio) => {
    const app = studio(),
      source = { id: "test", label: "Existing design", kind: "upload" };
    const docs = (one, ...more) => [{ path: "one.md", text: one }, ...more];
    const initial = await app.previewArchitectureImport(
      "Initial",
      { documents: docs("one", { path: "two.md", text: "two" }), source },
      signal,
    );
    assert.deepEqual(await readdir(root), [], "preview creates no storage");
    let current = await app.commitPreparedArchitectureImport(
      initial.token,
      signal,
    );
    current = await app.savePlanItem(
      current.id,
      { ...newPlanItem("R1"), title: "Keep me", owner: "design" },
      "Native plan",
      signal,
    );
    const refresh = { documents: docs("new"), source, mode: "refresh" };
    let preview = await app.previewArchitectureImport(
      "Refresh",
      refresh,
      signal,
    );
    assert.deepEqual(preview.summary.changed, ["one.md"]);
    assert.deepEqual(preview.summary.removed, ["two.md"]);
    assert.ok(preview.summary.keptNative.includes(planPath));
    current = await app.editArchitectureDocument(
      current.id,
      "meeting.md",
      "Later",
      "Meeting",
      signal,
    );
    await assert.rejects(
      app.commitPreparedArchitectureImport(preview.token, signal),
      /current architecture changed/,
    );

    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      app.importArchitecture("Cancelled", docs("x"), cancelled.signal),
      /cancelled/i,
    );
    await assert.rejects(
      app.importArchitecture(
        "Malformed",
        [{ path: "../outside.md", text: "x" }],
        signal,
      ),
      /relative document path/,
    );
    assert.equal(
      (await head(app)).id,
      current.id,
      "failed imports commit nothing",
    );

    preview = await app.previewArchitectureImport("Refresh", refresh, signal);
    current = await app.commitPreparedArchitectureImport(preview.token, signal);
    assert.ok(current.entities.some((e) => e.id === "plan:R1"));
    assert.deepEqual(
      current.documents
        .map((d) => d.path)
        .filter((p) => p.endsWith(".md"))
        .sort(),
      ["meeting.md", "one.md"],
    );
    await assert.rejects(
      app.commitPreparedArchitectureImport(preview.token, signal),
      /no longer available/,
    );
  }));

test("a refresh that meets a local edit shows both versions and applies only the reviewed choice", () =>
  inRoot(async (root, studio) => {
    const app = studio(),
      source = { id: "spec", label: "Specification", kind: "upload" },
      design = (text) => [{ path: "design.md", text }];
    const first = await app.importArchitecture(
      "original",
      design("original"),
      signal,
      {
        source,
        mode: "add",
      },
    );
    await app.editArchitectureDocument(
      first.id,
      "design.md",
      "local",
      "edit",
      signal,
    );
    const input = { documents: design("upstream"), source, mode: "refresh" };
    const pending = await app.previewArchitectureImport(
      "review",
      input,
      signal,
    );
    assert.deepEqual(
      pending.conflicts.map((c) => [c.local, c.incoming]),
      [["local", "upstream"]],
    );
    await assert.rejects(
      app.commitPreparedArchitectureImport(pending.token, signal),
      /resolve|preview/i,
    );
    const ready = await app.previewArchitectureImport(
      "review",
      { ...input, ...keep(pending.conflicts[0], "keep-local") },
      signal,
    );
    const saved = await app.commitPreparedArchitectureImport(
      ready.token,
      signal,
    );
    assert.equal(await textOf(app, saved.id, "design.md"), "local");
    assert.equal(
      (await app.previewArchitectureImport("again", input, signal)).conflicts
        .length,
      0,
      "keeping local advances the upstream baseline",
    );

    // A bundle whose plans collide with native plans can keep both.
    await mkdir(join(root, "other"));
    const other = studio(join(root, "other"));
    const exported = await other.savePlanItem(
      "",
      { ...newPlanItem("Imported"), title: "Foreign plan", owner: "team" },
      "Source",
      signal,
    );
    await app.savePlanItem(
      "",
      { ...newPlanItem("Native"), title: "Local plan", owner: "team" },
      "Local",
      signal,
    );
    const bundle = await other.exportArchitecture(exported.id);
    const clash = await app.previewArchitectureImport(
      "Bring plans",
      { bundle },
      signal,
    );
    assert.equal(clash.conflicts.length, 1);
    const both = await app.previewArchitectureImport(
      "Bring plans",
      { bundle, ...keep(clash.conflicts[0], "keep-both") },
      signal,
    );
    const merged = await app.commitPreparedArchitectureImport(
      both.token,
      signal,
    );
    for (const id of ["plan:Native", "plan:Imported"])
      assert.ok(
        merged.entities.some((e) => e.id === id),
        id,
      );
  }));

test("a document shared by two sources stays until its last source drops it", () =>
  inRoot(async (root, studio) => {
    const app = studio(),
      a = { id: "a", label: "Project A", kind: "upload" },
      b = { id: "b", label: "Project B", kind: "upload" },
      shared = { path: "shared.md", text: "Shared design" },
      own = (text) => ({ path: text.toLowerCase() + ".md", text });
    await app.importArchitecture("A", [shared, own("A")], signal, {
      source: a,
      mode: "add",
    });
    const both = await app.importArchitecture("B", [shared, own("B")], signal, {
      source: b,
      mode: "add",
    });
    const preview = await app.previewArchitectureImport(
      "Refresh A",
      { documents: [own("A")], source: a, mode: "refresh" },
      signal,
    );
    assert.deepEqual(preview.summary.keptShared, ["shared.md"]);
    assert.ok(!preview.summary.removed.includes("shared.md"));
    await app.commitPreparedArchitectureImport(preview.token, signal);
    let state = await app.importArchitecture(
      "A returns",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    await assert.rejects(
      app.importArchitecture(
        "Conflicting A",
        [{ ...shared, text: "Other" }],
        signal,
        {
          source: a,
          mode: "refresh",
        },
      ),
      /another source/,
    );
    assert.equal((await head(app)).id, state.id);
    await app.editArchitectureDocument(
      state.id,
      "shared.md",
      "Local edit",
      "Edit",
      signal,
    );
    state = await app.importArchitecture(
      "A unchanged",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    assert.equal(await textOf(app, state.id, "shared.md"), "Local edit");
    await app.editArchitectureDocument(
      state.id,
      "shared.md",
      shared.text,
      "Revert",
      signal,
    );
    await app.importArchitecture("A drops", [own("A")], signal, {
      source: a,
      mode: "refresh",
    });
    const none = await app.importArchitecture("B drops", [own("B")], signal, {
      source: b,
      mode: "refresh",
    });
    assert.ok(!none.documents.some((d) => d.path === "shared.md"));
    assert.equal(await textOf(app, both.id, "shared.md"), "Shared design");
  }));
