// SPDX-License-Identifier: MIT
// Importing design documents through Studio.
import test, { mock } from "node:test";
import fs from "node:fs";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { capacitySummary } from "../dist/architecture/import-policy.js";
import { historyStatus } from "../dist/architecture/history-status.js";
import { storeRetainedBytes } from "../dist/architecture/store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studioService from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";

const signal = new AbortController().signal;
const planPath = "architecture/plan.json";
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-import-studio-")),
    open = [];
  try {
    await run(root, (path = root) => {
      const app = studioService.createStudioService(path);
      open.push(app);
      return app;
    });
  } finally {
    for (const app of open) await studioService.close(app);
    await rm(root, { recursive: true, force: true });
  }
}
const textOf = async (app, revision, path) =>
  (await architectureDocument(app.architecture, revision, path)).text;
const head = async (app) =>
  (await queries.architectureOverview(app.architecture)).index;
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
    const initial = await imports.previewArchitectureImport(
      app.imports,
      "Initial",
      { documents: docs("one", { path: "two.md", text: "two" }), source },
      signal,
    );
    assert.deepEqual(await readdir(root), [], "preview creates no storage");
    let current = await imports.commitPreparedArchitectureImport(
      app.imports,
      initial.token,
      signal,
    );
    const store = await app.architecture.architectureStore;
    assert.equal(initial.capacity.retained.net, storeRetainedBytes(store));
    assert.equal(initial.capacity.live.net, current.measurements.bytes);
    current = await studioService.savePlanItem(
      app,
      current.id,
      { ...newPlanItem("R1"), title: "Keep me", owner: "design" },
      "Native plan",
      signal,
    );
    const refresh = { documents: docs("new"), source, mode: "refresh" };
    let preview = await imports.previewArchitectureImport(
      app.imports,
      "Refresh",
      refresh,
      signal,
    );
    assert.deepEqual(preview.summary.changed, ["one.md"]);
    assert.deepEqual(preview.summary.removed, ["two.md"]);
    // What Studio takes a folder for the same one by.
    assert.deepEqual(preview.broughtBefore, ["one.md"]);
    assert.ok(preview.summary.keptNative.includes(planPath));
    assert.equal(app.architecture.indexCache.has(current.id), false);
    current = await edits.editArchitectureDocument(
      app.architecture,
      current.id,
      "meeting.md",
      "Later",
      "Meeting",
      signal,
    );
    await assert.rejects(
      imports.commitPreparedArchitectureImport(
        app.imports,
        preview.token,
        signal,
      ),
      /current architecture changed/,
    );

    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      imports.importArchitecture(
        app.architecture,
        "Cancelled",
        docs("x"),
        cancelled.signal,
      ),
      /cancelled/i,
    );
    await assert.rejects(
      imports.importArchitecture(
        app.architecture,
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

    preview = await imports.previewArchitectureImport(
      app.imports,
      "Refresh",
      refresh,
      signal,
    );
    // Other writes leave one byte less than the reviewed refresh needs
    // after the free-space reserve. Nothing in the store has changed.
    const { net } = preview.capacity.retained;
    const disk = mock.method(fs, "statfsSync", () => ({
      blocks: 1000000n,
      bsize: 1n,
      bavail: 10000n + BigInt(net) - 1n,
    }));
    try {
      await assert.rejects(
        imports.commitPreparedArchitectureImport(
          app.imports,
          preview.token,
          signal,
        ),
        /no longer room/,
      );
      const blocked = await imports.previewArchitectureImport(
        app.imports,
        "Refresh",
        refresh,
        signal,
      );
      assert.equal(blocked.capacity.retained.remaining, -1);
      assert.equal(blocked.capacity.blockedBy, "records");
      assert.match(
        capacitySummary(blocked.capacity).join(" "),
        /disk space is short by 1 byte/i,
      );
      assert.equal((await head(app)).id, current.id);
    } finally {
      disk.mock.restore();
    }
    const limits = (hardBytes) =>
      fs.writeFileSync(
        join(root, ".pymtheg/settings.json"),
        JSON.stringify({
          version: 1,
          scenarios: {},
          history: { softBytes: 1, hardBytes },
        }),
      );
    limits(2);
    const full = await imports.previewArchitectureImport(
      app.imports,
      "Refresh",
      refresh,
      signal,
    );
    assert.ok(full.capacity.reclaimedBytes > 0);
    assert.ok(full.capacity.blockedBy);
    assert.match(
      capacitySummary(full.capacity).join(" "),
      /history\.hardBytes/,
    );
    assert.equal((await head(app)).id, current.id);
    // Exactly enough after lossless compaction.
    limits(full.capacity.retained.used + full.capacity.retained.net);
    preview = await imports.previewArchitectureImport(
      app.imports,
      "Refresh",
      refresh,
      signal,
    );
    assert.equal(preview.capacity.retained.remaining, 0);
    assert.doesNotMatch(capacitySummary(preview.capacity).join(" "), /prun/i);
    current = await imports.commitPreparedArchitectureImport(
      app.imports,
      preview.token,
      signal,
    );
    assert.equal(
      storeRetainedBytes(store) - preview.capacity.retained.used,
      preview.capacity.retained.net,
    );
    const status = await historyStatus(root);
    assert.equal(status.retainedBytes, status.hardBytes);
    assert.equal(status.softBytes, 1);
    assert.ok(current.entities.some((e) => e.id === "plan:R1"));
    assert.deepEqual(
      current.documents
        .map((d) => d.path)
        .filter((p) => p.endsWith(".md"))
        .sort(),
      ["meeting.md", "one.md"],
    );
    await assert.rejects(
      imports.commitPreparedArchitectureImport(
        app.imports,
        preview.token,
        signal,
      ),
      /no longer available/,
    );
  }));

test("a refresh that meets a local edit shows both versions and applies only the reviewed choice", () =>
  inRoot(async (root, studio) => {
    const app = studio(),
      source = { id: "spec", label: "Specification", kind: "upload" },
      design = (text) => [{ path: "design.md", text }];
    const first = await imports.importArchitecture(
      app.architecture,
      "original",
      design("original"),
      signal,
      {
        source,
        mode: "add",
      },
    );
    await edits.editArchitectureDocument(
      app.architecture,
      first.id,
      "design.md",
      "local",
      "edit",
      signal,
    );
    const input = { documents: design("upstream"), source, mode: "refresh" };
    const pending = await imports.previewArchitectureImport(
      app.imports,
      "review",
      input,
      signal,
    );
    assert.deepEqual(
      pending.conflicts.map((c) => [c.local, c.incoming]),
      [["local", "upstream"]],
    );
    await assert.rejects(
      imports.commitPreparedArchitectureImport(
        app.imports,
        pending.token,
        signal,
      ),
      /resolve|preview/i,
    );
    const ready = await imports.previewArchitectureImport(
      app.imports,
      "review",
      { ...input, ...keep(pending.conflicts[0], "keep-local") },
      signal,
    );
    const saved = await imports.commitPreparedArchitectureImport(
      app.imports,
      ready.token,
      signal,
    );
    assert.equal(await textOf(app, saved.id, "design.md"), "local");
    assert.equal(
      (
        await imports.previewArchitectureImport(
          app.imports,
          "again",
          input,
          signal,
        )
      ).conflicts.length,
      0,
      "keeping local advances the upstream baseline",
    );

    // A bundle whose plans collide with native plans can keep both.
    await mkdir(join(root, "other"));
    const other = studio(join(root, "other"));
    const exported = await studioService.savePlanItem(
      other,
      "",
      { ...newPlanItem("Imported"), title: "Foreign plan", owner: "team" },
      "Source",
      signal,
    );
    await studioService.savePlanItem(
      app,
      "",
      { ...newPlanItem("Native"), title: "Local plan", owner: "team" },
      "Local",
      signal,
    );
    const bundle = await queries.exportArchitecture(
      other.architecture,
      exported.id,
    );
    const clash = await imports.previewArchitectureImport(
      app.imports,
      "Bring plans",
      { bundle },
      signal,
    );
    assert.equal(clash.conflicts.length, 1);
    const both = await imports.previewArchitectureImport(
      app.imports,
      "Bring plans",
      { bundle, ...keep(clash.conflicts[0], "keep-both") },
      signal,
    );
    const merged = await imports.commitPreparedArchitectureImport(
      app.imports,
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
    await imports.importArchitecture(
      app.architecture,
      "A",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "add",
      },
    );
    const both = await imports.importArchitecture(
      app.architecture,
      "B",
      [shared, own("B")],
      signal,
      {
        source: b,
        mode: "add",
      },
    );
    const preview = await imports.previewArchitectureImport(
      app.imports,
      "Refresh A",
      { documents: [own("A")], source: a, mode: "refresh" },
      signal,
    );
    assert.deepEqual(preview.summary.keptShared, ["shared.md"]);
    assert.ok(!preview.summary.removed.includes("shared.md"));
    await imports.commitPreparedArchitectureImport(
      app.imports,
      preview.token,
      signal,
    );
    let state = await imports.importArchitecture(
      app.architecture,
      "A returns",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    await assert.rejects(
      imports.importArchitecture(
        app.architecture,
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
    await edits.editArchitectureDocument(
      app.architecture,
      state.id,
      "shared.md",
      "Local edit",
      "Edit",
      signal,
    );
    state = await imports.importArchitecture(
      app.architecture,
      "A unchanged",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    assert.equal(await textOf(app, state.id, "shared.md"), "Local edit");
    await edits.editArchitectureDocument(
      app.architecture,
      state.id,
      "shared.md",
      shared.text,
      "Revert",
      signal,
    );
    await imports.importArchitecture(
      app.architecture,
      "A drops",
      [own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    const none = await imports.importArchitecture(
      app.architecture,
      "B drops",
      [own("B")],
      signal,
      {
        source: b,
        mode: "refresh",
      },
    );
    assert.ok(!none.documents.some((d) => d.path === "shared.md"));
    assert.equal(await textOf(app, both.id, "shared.md"), "Shared design");
  }));
