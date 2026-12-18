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
  (await studioService.architectureDocument(app, revision, path)).text;
const head = async (app) =>
  (await studioService.architectureOverview(app)).index;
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
    const initial = await studioService.previewArchitectureImport(
      app,
      "Initial",
      { documents: docs("one", { path: "two.md", text: "two" }), source },
      signal,
    );
    assert.deepEqual(await readdir(root), [], "preview creates no storage");
    let current = await studioService.commitPreparedArchitectureImport(
      app,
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
    let preview = await studioService.previewArchitectureImport(
      app,
      "Refresh",
      refresh,
      signal,
    );
    assert.deepEqual(preview.summary.changed, ["one.md"]);
    assert.deepEqual(preview.summary.removed, ["two.md"]);
    assert.ok(preview.summary.keptNative.includes(planPath));
    assert.equal(app.architecture.indexCache.has(current.id), false);
    current = await studioService.editArchitectureDocument(
      app,
      current.id,
      "meeting.md",
      "Later",
      "Meeting",
      signal,
    );
    await assert.rejects(
      studioService.commitPreparedArchitectureImport(
        app,
        preview.token,
        signal,
      ),
      /current architecture changed/,
    );

    const cancelled = new AbortController();
    cancelled.abort();
    await assert.rejects(
      studioService.importArchitecture(
        app,
        "Cancelled",
        docs("x"),
        cancelled.signal,
      ),
      /cancelled/i,
    );
    await assert.rejects(
      studioService.importArchitecture(
        app,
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

    preview = await studioService.previewArchitectureImport(
      app,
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
        studioService.commitPreparedArchitectureImport(
          app,
          preview.token,
          signal,
        ),
        /no longer room/,
      );
      const blocked = await studioService.previewArchitectureImport(
        app,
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
    const full = await studioService.previewArchitectureImport(
      app,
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
    preview = await studioService.previewArchitectureImport(
      app,
      "Refresh",
      refresh,
      signal,
    );
    assert.equal(preview.capacity.retained.remaining, 0);
    assert.doesNotMatch(capacitySummary(preview.capacity).join(" "), /prun/i);
    current = await studioService.commitPreparedArchitectureImport(
      app,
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
      studioService.commitPreparedArchitectureImport(
        app,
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
    const first = await studioService.importArchitecture(
      app,
      "original",
      design("original"),
      signal,
      {
        source,
        mode: "add",
      },
    );
    await studioService.editArchitectureDocument(
      app,
      first.id,
      "design.md",
      "local",
      "edit",
      signal,
    );
    const input = { documents: design("upstream"), source, mode: "refresh" };
    const pending = await studioService.previewArchitectureImport(
      app,
      "review",
      input,
      signal,
    );
    assert.deepEqual(
      pending.conflicts.map((c) => [c.local, c.incoming]),
      [["local", "upstream"]],
    );
    await assert.rejects(
      studioService.commitPreparedArchitectureImport(
        app,
        pending.token,
        signal,
      ),
      /resolve|preview/i,
    );
    const ready = await studioService.previewArchitectureImport(
      app,
      "review",
      { ...input, ...keep(pending.conflicts[0], "keep-local") },
      signal,
    );
    const saved = await studioService.commitPreparedArchitectureImport(
      app,
      ready.token,
      signal,
    );
    assert.equal(await textOf(app, saved.id, "design.md"), "local");
    assert.equal(
      (
        await studioService.previewArchitectureImport(
          app,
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
    const bundle = await studioService.exportArchitecture(other, exported.id);
    const clash = await studioService.previewArchitectureImport(
      app,
      "Bring plans",
      { bundle },
      signal,
    );
    assert.equal(clash.conflicts.length, 1);
    const both = await studioService.previewArchitectureImport(
      app,
      "Bring plans",
      { bundle, ...keep(clash.conflicts[0], "keep-both") },
      signal,
    );
    const merged = await studioService.commitPreparedArchitectureImport(
      app,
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
    await studioService.importArchitecture(
      app,
      "A",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "add",
      },
    );
    const both = await studioService.importArchitecture(
      app,
      "B",
      [shared, own("B")],
      signal,
      {
        source: b,
        mode: "add",
      },
    );
    const preview = await studioService.previewArchitectureImport(
      app,
      "Refresh A",
      { documents: [own("A")], source: a, mode: "refresh" },
      signal,
    );
    assert.deepEqual(preview.summary.keptShared, ["shared.md"]);
    assert.ok(!preview.summary.removed.includes("shared.md"));
    await studioService.commitPreparedArchitectureImport(
      app,
      preview.token,
      signal,
    );
    let state = await studioService.importArchitecture(
      app,
      "A returns",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    await assert.rejects(
      studioService.importArchitecture(
        app,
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
    await studioService.editArchitectureDocument(
      app,
      state.id,
      "shared.md",
      "Local edit",
      "Edit",
      signal,
    );
    state = await studioService.importArchitecture(
      app,
      "A unchanged",
      [shared, own("A")],
      signal,
      {
        source: a,
        mode: "refresh",
      },
    );
    assert.equal(await textOf(app, state.id, "shared.md"), "Local edit");
    await studioService.editArchitectureDocument(
      app,
      state.id,
      "shared.md",
      shared.text,
      "Revert",
      signal,
    );
    await studioService.importArchitecture(app, "A drops", [own("A")], signal, {
      source: a,
      mode: "refresh",
    });
    const none = await studioService.importArchitecture(
      app,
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
