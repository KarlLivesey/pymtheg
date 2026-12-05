// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { RecoveryStore } from "../dist/studio/recovery.js";
import { StudioService } from "../dist/studio/service.js";
import {
  createDraftWriter,
  persistDraft,
  flushDraft,
  finishCommittedDraft,
} from "../dist/architecture/draft-writer.js";
import { newPlanItem } from "../dist/architecture/planning.js";

// ---- recovery
const draft = {
  drafts: [
    {
      path: "main.pym",
      text: "flow unsaved() -> Unit {}",
      baseHash: "original",
    },
  ],
  context: null,
};
test("drafts persist and stale writers cannot overwrite a newer recovery record", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-recovery-"));
  let first, second;
  try {
    first = await RecoveryStore.openOrCreate(root);
    second = await RecoveryStore.openOrCreate(root);
    assert.equal(first.read().revision, 0);
    first.save(0, draft);
    assert.throws(
      () => second.save(0, { drafts: [], context: null }),
      /changed in another/,
    );
    assert.equal(second.read().drafts[0].text, draft.drafts[0].text);
    first.close();
    first = null;
    const restored = await RecoveryStore.openOrCreate(root);
    try {
      assert.equal(restored.read().drafts.length, 1);
    } finally {
      restored.close();
    }
  } finally {
    first?.close();
    second?.close();
    await rm(root, { recursive: true, force: true });
  }
});
test("killing a writer before commit leaves the previous draft intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-recovery-crash-"));
  let child;
  try {
    const store = await RecoveryStore.openOrCreate(root);
    store.save(0, draft);
    store.close();
    child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import {DatabaseSync} from 'node:sqlite';const db=new DatabaseSync(process.argv[1]);db.exec('BEGIN IMMEDIATE');db.prepare('UPDATE workspace SET payload=? WHERE id=1').run(JSON.stringify({drafts:[],context:null}));console.log('READY');setInterval(()=>{},1000);`,
        join(root, ".pymtheg/shared/drafts.sqlite"),
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const exited = new Promise((resolve) => child.once("exit", resolve));
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.stdout.on("data", (data) => {
        if (String(data).includes("READY")) resolve();
      });
      child.once("exit", () => reject(Error("Writer exited before readiness")));
    });
    child.kill("SIGKILL");
    await exited;
    const restored = await RecoveryStore.openOrCreate(root);
    try {
      assert.equal(restored.read().drafts[0].text, draft.drafts[0].text);
    } finally {
      restored.close();
    }
  } finally {
    child?.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
});
test("history is bounded and interrupted runs are never restored as passes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-history-"));
  try {
    const store = await RecoveryStore.openOrCreate(root);
    const request = {
      clientId: "test",
      revision: 0,
      file: "main.pym",
      buffers: { "main.pym": "secret draft" },
      kind: "check",
      entry: "main",
      seed: "42",
      maxSteps: 6,
      maxSamples: 10,
    };
    for (let i = 0; i < 4; i++)
      store.saveRun({
        sequence: 0,
        id: String(i),
        request,
        status: "running",
        phase: "loading",
        report: null,
        symbols: [],
        error: null,
      });
    store.close();
    const restored = await RecoveryStore.openOrCreate(root);
    try {
      const runs = restored.runs();
      assert.equal(runs.length, 3);
      assert.ok(
        runs.every(
          (r) => r.status === "cancelled" && r.error.includes("not a pass"),
        ),
      );
      assert.ok(runs.every((r) => Object.keys(r.request.buffers).length === 0));
    } finally {
      restored.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

// ---- recovery-ownership-events
test("successful recovery ownership is pushed immediately; stale ownership changes nothing", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-recovery-event-"));
  const service = new StudioService(root);
  try {
    await service.initializeRecovery();
    const events = [];
    const unsub = service.subscribe((e) => events.push(e));
    const before = service.readRecovery();
    const first = await service.saveRecovery(
      before.revision,
      { drafts: [], context: null },
      "window-a",
    );
    assert.deepEqual(events, [
      { kind: "recovery", revision: first.revision, owner: "window-a" },
    ]);
    const second = await service.saveRecovery(
      first.revision,
      { drafts: [], context: null },
      "window-b",
    );
    assert.equal(events.at(-1).owner, "window-b");
    assert.equal(events.at(-1).revision, second.revision);
    await assert.rejects(
      service.saveRecovery(
        first.revision,
        { drafts: [], context: null },
        "window-a",
      ),
      /RecoveryConflict/,
    );
    assert.equal(events.length, 2);
    assert.equal(service.readRecovery().revision, second.revision);
    unsub();
  } finally {
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
});

// ---- committed-recovery
for (const competing of [false, true])
  test(`confirmed save stays successful when recovery ${competing ? "belongs to another writer" : "can be cleared"}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-commit-recovery-")),
      app = new StudioService(root),
      signal = new AbortController().signal;
    try {
      const original = {
        ...newPlanItem("R1"),
        title: "Original",
        owner: "team",
      };
      const base = await app.savePlanItem("", original, "Initial", signal);
      const changed = { ...original, title: "Confirmed design change" },
        target = { document: "architecture/plan.json", originalId: "R1" };
      const draft = {
        kind: "plan",
        baseRevision: base.id,
        item: changed,
        target,
      };
      const writer = createDraftWriter(0, null, (version, value) =>
        app.saveArchitectureDraft(version, value),
      );
      persistDraft(writer, draft);
      await flushDraft(writer);
      if (competing)
        await app.saveArchitectureDraft(1, {
          kind: "plan",
          baseRevision: base.id,
          item: { ...newPlanItem("R2"), title: "Other session", owner: "team" },
        });
      const saved = await app.savePlanItem(
        base.id,
        changed,
        "Confirmed",
        signal,
        target,
      );
      let reload = false;
      const warning = await finishCommittedDraft(writer, () => {
        reload = true;
      });
      assert.equal(
        (await app.architectureRecord(saved.id, "plan:R1")).data.title,
        changed.title,
      );
      assert.equal(reload, competing);
      if (competing) {
        assert.match(warning, /design was saved/);
        assert.equal(
          (await app.architectureDraft()).draft.item.title,
          "Other session",
        );
        assert.equal(writer.value.item.title, changed.title);
      } else {
        assert.equal(warning, null);
        assert.equal((await app.architectureDraft()).draft, null);
      }
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
