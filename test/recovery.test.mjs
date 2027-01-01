// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { emptyReport } from "../dist/reporting/report.js";
import {
  createDraftWriter,
  persistDraft,
  flushDraft,
  finishCommittedDraft,
} from "../dist/architecture/draft-writer.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as recoveryStore from "../dist/studio/recovery.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";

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
    first = await recoveryStore.openRecoveryStore(root);
    second = await recoveryStore.openRecoveryStore(root);
    assert.equal(recoveryStore.read(first).revision, 0);
    recoveryStore.save(first, 0, draft);
    assert.throws(
      () => recoveryStore.save(second, 0, { drafts: [], context: null }),
      /changed in another/,
    );
    assert.equal(
      recoveryStore.read(second).drafts[0].text,
      draft.drafts[0].text,
    );
    recoveryStore.close(first);
    first = null;
    const restored = await recoveryStore.openRecoveryStore(root);
    try {
      assert.equal(recoveryStore.read(restored).drafts.length, 1);
    } finally {
      recoveryStore.close(restored);
    }
  } finally {
    first && recoveryStore.close(first);
    second && recoveryStore.close(second);
    await rm(root, { recursive: true, force: true });
  }
});
test("killing a writer before commit leaves the previous draft intact", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-recovery-crash-"));
  let child;
  try {
    const store = await recoveryStore.openRecoveryStore(root);
    recoveryStore.save(store, 0, draft);
    recoveryStore.close(store);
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
    const restored = await recoveryStore.openRecoveryStore(root);
    try {
      assert.equal(
        recoveryStore.read(restored).drafts[0].text,
        draft.drafts[0].text,
      );
    } finally {
      recoveryStore.close(restored);
    }
  } finally {
    child?.kill("SIGKILL");
    await rm(root, { recursive: true, force: true });
  }
});
/** A report as a later version could write it. */
function laterReport(file) {
  const empty = emptyReport("check");
  const span = { file, start: 0, end: 1 };
  const finding = {
    code: "B018",
    severity: "info",
    message: "m",
    span,
    related: [],
    path: [],
  };
  return {
    ...empty,
    snapshot: { id: "s", files: [{ file, hash: "h", text: "x" }] },
    later: { any: "thing" },
    diagnostics: [
      { ...finding, about: { kind: "never-heard-of", why: "new" } },
    ],
    results: [
      {
        propertyId: `${file}#a/b`,
        propertyHash: "h",
        analysisKind: "b",
        outcome: "established",
        method: "structural",
        completion: "complete",
        scope: { snapshotHash: "s", configurationHash: "c" },
        assumptions: [],
        outstandingObligations: [],
        witnessOrDerivation: null,
        witnessValidation: "not_applicable",
        diagnostics: [],
        toolVersions: {},
        measurements: {},
        weather: [{ kind: "wet" }],
      },
    ],
  };
}
test("history is bounded and interrupted runs are never restored as passes", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-history-"));
  try {
    const store = await recoveryStore.openRecoveryStore(root);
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
      recoveryStore.saveRun(store, {
        sequence: 0,
        id: String(i),
        request:
          i === 3
            ? {
                ...request,
                kind: "verify",
                cover: "Pool.start",
                deadlockFree: true,
              }
            : request,
        status: "running",
        phase: "loading",
        report: null,
        symbols: [],
        error: null,
      });
    // The last but one has a report of a later version, with a field and a
    // kind of finding that are new there. It is read without them, and kept.
    const report = laterReport(join(root, "main.pym"));
    store.runsDb
      .prepare(
        "UPDATE history SET payload=json_set(payload,'$.report',json(?)) WHERE id='2'",
      )
      .run(JSON.stringify(report));
    recoveryStore.close(store);
    const restored = await recoveryStore.openRecoveryStore(root);
    try {
      const runs = recoveryStore.runs(restored);
      assert.equal(runs.length, 3);
      assert.equal(runs[1].passedOver, 3);
      const [result] = runs[1].report.results;
      assert.deepEqual(
        ["later" in runs[1].report, "weather" in result, "outcome" in result],
        [false, false, true],
      );
      assert.ok(!("about" in runs[1].report.diagnostics[0]));
      const { payload } = restored.runsDb
        .prepare("SELECT payload FROM history WHERE id='2'")
        .get();
      assert.deepEqual(JSON.parse(payload).report, report);
      assert.equal(runs[0].request.cover, "Pool.start");
      assert.equal(runs[0].request.deadlockFree, true);
      assert.equal(runs[1].request.cover, undefined);
      assert.equal(runs[1].request.deadlockFree, undefined);
      assert.ok(
        runs.every(
          (r) => r.status === "cancelled" && r.error.includes("not a pass"),
        ),
      );
      assert.ok(runs.every((r) => Object.keys(r.request.buffers).length === 0));
      // One that this version cannot read costs no other, and is kept.
      restored.runsDb.exec(
        "UPDATE history SET payload=json_set(payload,'$.status','resting') WHERE id='2'",
      );
      assert.deepEqual(
        recoveryStore.runs(restored).map(({ id }) => id),
        ["3", "1"],
      );
      assert.match(
        recoveryStore.read(restored).error,
        /^One earlier run cannot be read by this version/,
      );
      assert.equal(
        restored.runsDb.prepare("SELECT count(*) AS n FROM history").get().n,
        3,
      );
    } finally {
      recoveryStore.close(restored);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Studio opens a report of a later version without what it does not know, and refuses what it cannot read", async () => {
  const folder = await mkdtemp(join(tmpdir(), "pym-later-"));
  try {
    const outfile = join(folder, "report-files.mjs");
    await build({
      entryPoints: ["web/src/report-files.ts"],
      outfile,
      bundle: true,
      platform: "node",
      format: "esm",
    });
    const { importReport } = await import(pathToFileURL(outfile).href);
    const open = (change) => {
      const report = laterReport("main.pym");
      change(report);
      return importReport(
        new TextEncoder().encode(JSON.stringify(report)).buffer,
        undefined,
      );
    };
    const { run } = open(() => {});
    assert.equal(run.passedOver, 3);
    assert.doesNotMatch(JSON.stringify(run), /weather|never-heard-of|any/);
    const own = open((report) => {
      delete report.later;
      delete report.results[0].weather;
      // A kind of a later version in a field that is known: that one is kept.
      report.results[0].takes = [{ kind: "later-kind", what: "so" }];
      report.diagnostics[0].about = {
        kind: "not-tried",
        name: "f",
        because: { reason: "r" },
      };
    });
    assert.equal(own.run.passedOver, undefined);
    assert.equal(own.run.report.results[0].takes[0].kind, "later-kind");
    assert.equal(own.run.report.diagnostics[0].about.name, "f");
    // Known, for a reason that is new.
    const reason = open((report) => {
      report.diagnostics[0].about = {
        kind: "not-tried",
        name: "f",
        because: { weather: "wet" },
      };
    });
    assert.equal(reason.run.passedOver, 3);
    for (const [change, said] of [
      [
        (r) => (r.results[0].outcome = "maybe"),
        /A later Pymtheg wrote this.* Check the “outcome” field\. Update Pymtheg/,
      ],
      [
        (r) => delete r.results[0].scope,
        /A later Pymtheg wrote this.* Missing required field “scope”/,
      ],
      [
        (r) => (r.schemaVersion = "pymtheg.report/v2"),
        /A later Pymtheg wrote this/,
      ],
      // Any other file, picked by mistake.
      [(r) => delete r.schemaVersion, /^This is not a Pymtheg check report\./],
      [
        (r) => (r.diagnostics[0].about = { name: "f" }),
        /cannot read it|does not match/,
      ],
      [
        (r) => {
          delete r.later;
          delete r.results[0].weather;
          delete r.diagnostics[0].about;
          r.diagnostics[0].severity = 3;
        },
        /does not match the Pymtheg evidence schema\. Check the “severity” field/,
      ],
    ])
      assert.match(open(change).error, said);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

// ---- recovery-ownership-events
test("successful recovery ownership is pushed immediately; stale ownership changes nothing", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-recovery-event-"));
  const service = studio.createStudioService(root);
  try {
    await studio.initializeRecovery(service);
    const events = [];
    const unsub = studio.subscribe(service, (e) => events.push(e));
    const before = studio.readRecovery(service);
    const first = await studio.saveRecovery(
      service,
      before.revision,
      { drafts: [], context: null },
      "window-a",
    );
    assert.deepEqual(events, [
      { kind: "recovery", revision: first.revision, owner: "window-a" },
    ]);
    const second = await studio.saveRecovery(
      service,
      first.revision,
      { drafts: [], context: null },
      "window-b",
    );
    assert.equal(events.at(-1).owner, "window-b");
    assert.equal(events.at(-1).revision, second.revision);
    await assert.rejects(
      studio.saveRecovery(
        service,
        first.revision,
        { drafts: [], context: null },
        "window-a",
      ),
      /RecoveryConflict/,
    );
    assert.equal(events.length, 2);
    assert.equal(studio.readRecovery(service).revision, second.revision);
    unsub();
  } finally {
    await studio.close(service);
    await rm(root, { recursive: true, force: true });
  }
});

// ---- committed-recovery
for (const competing of [false, true])
  test(`confirmed save stays successful when recovery ${competing ? "belongs to another writer" : "can be cleared"}`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-commit-recovery-")),
      app = studio.createStudioService(root),
      signal = new AbortController().signal;
    try {
      const original = {
        ...newPlanItem("R1"),
        title: "Original",
        owner: "team",
      };
      const base = await studio.savePlanItem(
        app,
        "",
        original,
        "Initial",
        signal,
      );
      const changed = { ...original, title: "Confirmed design change" },
        target = { document: "architecture/plan.json", originalId: "R1" };
      const draft = {
        kind: "plan",
        baseRevision: base.id,
        item: changed,
        target,
      };
      const writer = createDraftWriter(0, null, (version, value) =>
        studio.saveArchitectureDraft(app, version, value),
      );
      persistDraft(writer, draft);
      await flushDraft(writer);
      if (competing)
        await studio.saveArchitectureDraft(app, 1, {
          kind: "plan",
          baseRevision: base.id,
          item: { ...newPlanItem("R2"), title: "Other session", owner: "team" },
        });
      const saved = await studio.savePlanItem(
        app,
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
        (
          await queries.architectureRecord(
            app.architecture,
            saved.id,
            "plan:R1",
          )
        ).data.title,
        changed.title,
      );
      assert.equal(reload, competing);
      if (competing) {
        assert.match(warning, /design was saved/);
        assert.equal(
          (await studio.architectureDraft(app)).draft.item.title,
          "Other session",
        );
        assert.equal(writer.value.item.title, changed.title);
      } else {
        assert.equal(warning, null);
        assert.equal((await studio.architectureDraft(app)).draft, null);
      }
    } finally {
      await studio.close(app);
      await rm(root, { recursive: true, force: true });
    }
  });
