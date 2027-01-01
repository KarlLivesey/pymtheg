// SPDX-License-Identifier: MIT
// Studio: the local API, file saves, checks with guided inputs, scenarios,
// recovery and draft saving.
import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  cp,
  mkdir,
  mkdtemp,
  writeFile,
  readFile,
  rm,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startStudio } from "../dist/studio/server.js";
import {
  answerQuestion,
  askQuestion,
} from "../dist/architecture/questions-change.js";
import { answerPlan, closePlan } from "../dist/studio/plan-reader.js";
import {
  closeCodeGraph,
  codeGraphJobs,
  readCodeGraph,
} from "../dist/studio/code-graph-jobs.js";
import { commandFor, whyNotKnown } from "../dist/shared/not-known-words.js";
import { placeOfName } from "../dist/studio/name-place.js";
import { DatabaseSync } from "node:sqlite";
import { storagePath } from "../dist/storage/local.js";
import { mergeRun } from "../dist/studio/state.js";
import {
  createDraftWriter,
  persistDraft,
  flushDraft,
  clearDraft,
  draftPending,
  draftBlocked,
} from "../dist/architecture/draft-writer.js";
import * as studio from "../dist/studio/service.js";
import * as imports from "../dist/architecture/imports.js";
import { executeGraph } from "../dist/graph/commands.js";
import {
  createCodeLink,
  createRequirement,
} from "../dist/architecture/code-links.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { initializeWorkspace } from "../dist/project/workspace.js";
import { findingPresenter } from "../dist/reporting/explain.js";

const source =
  "op read() -> Unit cost calls exact 1; flow f() -> Unit { call read(); }";
async function fixture(fn, text = source, prepare = async () => {}) {
  const dir = await mkdtemp(join(tmpdir(), "pym-studio-"));
  let app;
  try {
    await writeFile(join(dir, "main.pym"), text);
    await prepare(dir);
    app = await startStudio({ path: dir });
    await fn(app, dir);
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
}
function api(app, path, body, extra = {}) {
  return fetch(new URL(path, app.url), {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: "Bearer " + app.token,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...extra,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const check = (extra = {}) => ({
  clientId: "test",
  revision: 0,
  file: "main.pym",
  buffers: {},
  kind: "check",
  entry: "f",
  seed: "42",
  maxSteps: 6,
  maxSamples: 10,
  ...extra,
});
// Runs `start` and resolves with the first finished run.
async function finishedRun(service, start, onRun = () => {}) {
  const done = new Promise((resolve) => {
    const off = studio.subscribe(service, (e) => {
      if (e.kind !== "run") return;
      onRun(e.run);
      if (e.run.status !== "running") {
        off();
        resolve(e.run);
      }
    });
  });
  await start();
  return done;
}

const damaged = "not a sqlite database";
test("the local API needs the token, refuses other origins and keeps saves inside the project; checks use unsaved editor text beside a corrupt recovery database, which is reported and never altered; named scenarios refuse configuration conflicts", () =>
  fixture(
    async (app, dir) => {
      const recovery = (await studio.project(app.service)).recovery;
      assert.equal(recovery.enabled, false);
      assert.match(recovery.error, /Recovery unavailable/);
      const unavailable = await api(app, "/api/recovery");
      assert.equal(unavailable.status, 503);
      assert.equal((await unavailable.json()).error, recovery.error);
      const buffers = {
        "main.pym": source.replace("call read();", "call read(); call read();"),
      };
      const run = await finishedRun(app.service, async () =>
        assert.equal(
          (await api(app, "/api/run", check({ revision: 2, buffers }))).status,
          202,
        ),
      );
      assert.equal(run.status, "completed");
      assert.ok(run.report.results.some((r) => r.completion === "complete"));
      assert.equal(run.request.revision, 2);
      assert.equal(
        run.report.results.find((r) => r.propertyId.includes("#f/cost/"))
          .witnessOrDerivation.maximum,
        "2",
      );

      const original = await studio.project(app.service);
      const rounded = await api(
        app,
        "/api/run",
        check({
          scope: { inputs: { x: [JSON.rawJSON("1.0000000000000001")] } },
        }),
      );
      assert.equal(rounded.status, 400);
      assert.match((await rounded.json()).error, /whole numbers/);
      const saved = await studio.saveScenario(
        app.service,
        "small",
        { file: "main.pym", entry: "f", scope: {} },
        original.configHash,
      );
      assert.equal(saved.config.scenarios.small.entry, "f");
      const external = {
        version: 1,
        scenarios: { other: { file: "main.pym", entry: "f" } },
      };
      await mkdir(join(dir, ".pymtheg"), { recursive: true });
      await writeFile(
        join(dir, ".pymtheg/settings.json"),
        JSON.stringify(external),
      );
      await assert.rejects(
        studio.saveScenario(
          app.service,
          "small",
          { file: "main.pym", entry: "f" },
          saved.hash,
        ),
        /changed on disk/,
      );
      assert.deepEqual(
        JSON.parse(await readFile(join(dir, ".pymtheg/settings.json"), "utf8")),
        external,
      );
      assert.equal((await fetch(new URL("/api/project", app.url))).status, 401);
      // A missing asset is a plain 404 that names no filesystem path.
      const missing = await fetch(new URL("/assets/missing.js", app.url));
      assert.equal(missing.status, 404);
      assert.deepEqual(await missing.json(), { error: "Not found" });
      assert.equal(
        (
          await api(app, "/api/project", undefined, {
            Origin: "https://evil.invalid",
          })
        ).status,
        403,
      );
      const project = await (await api(app, "/api/project")).json();
      assert.equal(project.files[0].text, source);
      await symlink("/tmp", join(dir, "escape"));
      for (const path of ["../outside.pym", "escape/outside.pym"])
        assert.equal(
          (
            await api(app, "/api/save", {
              path,
              text: "bad",
              expectedHash: null,
            })
          ).status,
          403,
          path,
        );

      await writeFile(join(dir, "main.pym"), "external edit");
      const stale = await api(app, "/api/save", {
        path: "main.pym",
        text: "my edit",
        expectedHash: project.files[0].hash,
      });
      assert.equal(stale.status, 409);
      // By this the page knows it, not by the words of the message.
      assert.equal((await stale.json()).conflictKind, "source-file");
      assert.equal(
        await readFile(join(dir, "main.pym"), "utf8"),
        "external edit",
      );

      await assert.rejects(
        studio.save(app.service, "main.pym", "", null),
        /already exists/,
      );
      await studio.save(app.service, "missing/new.pym", "", null);
      assert.equal(await readFile(join(dir, "missing/new.pym"), "utf8"), "");
      await mkdir(join(dir, "dist"));
      await assert.rejects(
        studio.save(app.service, "dist/new.pym", "", null),
        /excluded/,
      );
      assert.equal(
        await readFile(join(dir, ".pymtheg/shared/drafts.sqlite"), "utf8"),
        damaged,
      );
    },
    source,
    async (dir) => {
      await mkdir(join(dir, ".pymtheg/shared"), { recursive: true });
      await writeFile(join(dir, ".pymtheg/shared/drafts.sqlite"), damaged);
    },
  ));

const nested =
  Array.from(
    { length: 8 },
    (_, i) =>
      `type T${i} = {${Array.from({ length: 8 }, (_, f) => `f${f}: ${i ? "T" + (i - 1) : "Nat"}`).join(",")}};`,
  ).join("\n") + "\nflow inspect(value: T7) -> Bool {return true;}\n";

test("an input too large to guide is refused while other results complete; cancelling keeps findings", () =>
  fixture(async (app) => {
    const options = check({ entry: "", maxSamples: 1 });
    const run = await finishedRun(app.service, () =>
      studio.start(app.service, options),
    );
    assert.equal(run.status, "completed");
    const callable = run.symbols.find((s) => s.name === "inspect").callable;
    assert.equal(callable.parameters[0].shape.kind, "unsupported");
    assert.match(callable.parameters[0].shape.label, /Guided input size limit/);
    assert.equal(callable.result.kind, "bool");
    assert.ok(run.report.results.length);

    const cancelled = await finishedRun(
      app.service,
      () => studio.start(app.service, { ...options, revision: 1 }),
      (r) =>
        r.phase === "preparing input controls" &&
        studio.cancel(app.service, r.id),
    );
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.report.session.state, "Cancelled");
    assert.ok(cancelled.report.results.length);
  }, nested));

test("an architecture write and an input trial run side by side", async () => {
  const root = await mkdtemp(join(tmpdir(), "pym-independent-")),
    app = studio.createStudioService(root);
  try {
    await writeFile(
      join(root, "main.pym"),
      "flow f(value: Nat) -> Nat { return value; }",
    );
    const run = await finishedRun(app, () => studio.start(app, check()));
    const [saved, result] = await Promise.all([
      imports.importArchitecture(
        app.architecture,
        "Notes",
        [{ path: "notes.md", text: "A note" }],
        new AbortController().signal,
      ),
      studio.tryInputs(
        app,
        run.id,
        "f",
        { value: "42" },
        new AbortController().signal,
      ),
    ]);
    assert.equal(result.output, "42");
    assert.ok(saved.documents.some((d) => d.path === "notes.md"));
  } finally {
    await studio.close(app);
    await rm(root, { recursive: true, force: true });
  }
});

test("run history keeps the newest state of each run and the last ten runs", () => {
  const completed = { id: "r", sequence: 5, status: "completed" };
  assert.deepEqual(
    mergeRun([completed], { id: "r", sequence: 2, status: "running" }),
    [completed],
  );
  let list = [];
  for (let i = 0; i < 20; i++)
    list = mergeRun(list, { id: String(i), sequence: 1, status: "completed" });
  assert.deepEqual([list.length, list[0].id], [10, "19"]);
});

test("each design keeps what its last check of each kind found, until it is mended and checked again or changed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pym-known-"));
  const put = (name, text) => writeFile(join(dir, name), text);
  let app;
  try {
    await initializeWorkspace(dir);
    await put("good.pym", source);
    await put("bad.pym", "flow broken( {");
    await put(
      "m.pym",
      await readFile(
        new URL("../examples/mvp/checkout-stock-leak.pym", import.meta.url),
        "utf8",
      ),
    );
    app = await startStudio({ path: dir });
    const run = (file, extra) =>
      finishedRun(app.service, () =>
        studio.start(app.service, check({ file, maxSteps: 12, ...extra })),
      );
    const known = async () =>
      (await studio.project(app.service)).known.designs.map(
        ({ file, findings, changed, elsewhere }) => [
          file,
          findings,
          changed,
          ...elsewhere.map(
            (e) => `${e.check} ${e.entry}: ${e.files} ${e.findings}`,
          ),
        ],
      );
    const { symbols } = await run("m.pym");
    const entry = symbols.find((s) => s.kind === "machine").id;
    const { report } = await run("m.pym", { kind: "verify", entry });
    const { title, why } = findingPresenter(report)(report.diagnostics[0]);
    assert.deepEqual(
      [title, why],
      [
        "terminalReleasesStock can be broken: after cancel, phase is 4 and reserved is yes",
        "The shortest way there has 1 step: cancel.",
      ],
    );
    // Met by another kind of check, it is the same finding.
    await run("m.pym", { kind: "simulate", entry, maxSamples: 100 });
    // Another kind of check of it does not take that back, nor do ten runs of
    // others the one before them.
    await run("m.pym");
    await run("bad.pym");
    for (let i = 0; i < 10; i++) await run("good.pym");
    const found = [
      ["bad.pym", 1, []],
      ["m.pym", 1, []],
    ];
    assert.deepEqual(await known(), found);
    // Faults and what is worth a look apart; clean only what was checked as it
    // is now; of one never checked, nothing.
    const facts = async () => {
      const { designs, clean } = (await studio.project(app.service)).known;
      return [
        designs.map((d) => `${d.file} ${d.faults} of ${d.findings}`),
        clean,
      ];
    };
    await put("never.pym", source);
    await put(
      "look.pym",
      "op read() -> Unit effects(remote.Store) stable;\nflow f(n: Nat) -> Unit effects(remote.Store) bound n <= 3 { for i in n { call read(); } }",
    );
    await run("look.pym");
    const [withMore, clean] = await facts();
    assert.deepEqual(withMore.slice(0, 2), ["bad.pym 1 of 1", "m.pym 1 of 1"]);
    assert.match(withMore[2], /^look\.pym 0 of [1-9]/);
    assert.deepEqual(clean, ["good.pym"]);
    // What is trusted is not open, and what is broken is not open as well.
    await put("given.pym", "op pick() -> Bool ensures result;");
    await run("given.pym");
    await put("wrong.pym", "flow f() -> Nat { return false; }");
    await run("wrong.pym");
    const { designs } = (await studio.project(app.service)).known;
    assert.ok((await facts())[1].includes("given.pym"));
    assert.equal(designs.find((d) => d.file === "wrong.pym").unsettled, 0);
    await rm(join(dir, "given.pym"));
    await rm(join(dir, "wrong.pym"));
    await put("good.pym", source + "\n");
    assert.deepEqual((await facts())[1], []);
    await put("good.pym", source);
    assert.deepEqual((await facts())[1], ["good.pym"]);
    await rm(join(dir, "look.pym"));
    await app.close();
    app = await startStudio({ path: dir });
    assert.deepEqual(await known(), found);
    // What verifying a flow finds in a file it uses is told of the flow, and
    // the plain checks of both do not take it back.
    await put("lib.pym", "flow inner(ok: Bool) -> Unit { assert ok; }");
    await put(
      "uses.pym",
      'import "lib.pym"; flow outer() -> Unit { call inner(false); }',
    );
    const uses = await run("uses.pym");
    const outer = uses.symbols.find((s) => s.name === "outer").id;
    await run("uses.pym", { kind: "verify", entry: outer });
    await run("lib.pym");
    await run("uses.pym");
    found.push(["uses.pym", 0, [], "verify outer: lib.pym 1"]);
    assert.deepEqual(await known(), found);
    // What it met there is a fault only where it is one.
    const met = async (file) =>
      (await studio.project(app.service)).known.designs.find(
        (d) => d.file === file,
      ).elsewhere[0];
    assert.equal((await met("uses.pym")).faults, 1);
    await put(
      "calm.pym",
      "op read() -> Unit effects(remote.Store) stable;\nflow f() -> Unit effects(remote.Store) { call read(); }\nflow inner() -> Unit {}",
    );
    await put(
      "calls.pym",
      'import "calm.pym"; flow outer() -> Unit { call inner(); }',
    );
    const calls = await run("calls.pym");
    await run("calls.pym", {
      kind: "verify",
      entry: calls.symbols.find((s) => s.name === "outer").id,
    });
    const { findings, faults } = await met("calls.pym");
    assert.deepEqual([findings, faults], [1, 0]);
    await rm(join(dir, "calls.pym"));
    await rm(join(dir, "calm.pym"));
    // A result that cannot be read is as if it had never been, once the run
    // it was of is kept no longer.
    for (let i = 0; i < 3; i++) await run("good.pym");
    await app.close();
    const cache = new DatabaseSync(
      join(dir, ".pymtheg/rebuildable/runs.sqlite"),
    );
    cache.exec(
      "UPDATE design_results SET payload = substr(payload, 1, 20) WHERE key LIKE '%uses.pym%'",
    );
    // One of an earlier version does not say which are faults.
    cache.exec(
      `UPDATE design_results SET payload = json_remove(payload, '$.found."bad.pym".faults') WHERE key LIKE '%bad.pym%'`,
    );
    cache.close();
    app = await startStudio({ path: dir });
    const [earlier] = await facts();
    assert.ok(earlier.includes("bad.pym null of 1"), earlier.join());
    found.pop();
    assert.deepEqual(await known(), found);
    // An import that was not there and is made later is another text, too.
    await put("needs.pym", 'import "late/lib.pym"; flow f() -> Unit { g(); }');
    await run("needs.pym");
    const of = async (file) => (await known()).find(([name]) => name === file);
    assert.ok((await of("needs.pym"))[1]);
    await mkdir(join(dir, "late"));
    await put("late/lib.pym", "flow g() -> Unit {}");
    assert.deepEqual(await of("needs.pym"), ["needs.pym", 0, ["check"]]);
    // Nor does one that is there and is no design hide what was found.
    for (const path of ["late", "notes.md"]) {
      await put("notes.md", "# Notes");
      await put("needs.pym", `import "${path}"; flow f() -> Unit { g(); }`);
      await run("needs.pym");
      const [, findings, changed] = await of("needs.pym");
      assert.ok(findings > 1 && !changed.length, path);
      await rm(join(dir, path), { recursive: true });
      assert.deepEqual(await of("needs.pym"), ["needs.pym", 0, ["check"]]);
    }
    await rm(join(dir, "needs.pym"));
    // A folder made again in the place of one that is watched: what Studio
    // saves and checks in it counts, whether or not the watch says so.
    const open = () => app.service.knowledge.known.designs.map((d) => d.file);
    await mkdir(join(dir, "d"));
    await put("d/a.pym", "flow broken( {");
    await run("d/a.pym");
    await known();
    assert.ok(open().includes("d/a.pym"));
    app.service.knowledge.watchers
      .get("d")
      .watcher.removeAllListeners("change");
    await rm(join(dir, "d"), { recursive: true });
    await mkdir(join(dir, "d"));
    await put("d/a.pym", "flow broken( {");
    const { hash } = await studio.sourceFile(app.service, "d/a.pym");
    await studio.save(app.service, "d/a.pym", source, hash);
    await run("d/a.pym");
    await app.service.knowledge.looking;
    assert.ok(!open().includes("d/a.pym"));
    // Text that was not saved says nothing of the file.
    await run("good.pym", { buffers: { "good.pym": "flow broken( {" } });
    assert.deepEqual(await known(), found);
    // The screens are told of a change made by whomever.
    const told = new Promise((resolve) => {
      const off = studio.subscribe(app.service, (event) => {
        if (event.kind !== "designs") return;
        off();
        resolve(event.known.designs.find((d) => d.file === "bad.pym").changed);
      });
    });
    await put("bad.pym", source);
    assert.deepEqual(await told, ["check"]);
    await run("bad.pym");
    await rm(join(dir, "m.pym"));
    assert.deepEqual(await known(), []);
    // What the plan says needs attention rests on the designs too: the list
    // hears of a change as the record's own page does, and also that it is
    // taken back; the screens are told.
    const charge = (answer) =>
      put("pay.pym", `flow charge() -> Bool { return ${answer}; }`);
    const get = async (path) => {
      const response = await fetch(
        new URL("/api/architecture/" + path, app.url),
        { headers: { Authorization: "Bearer " + app.token } },
      );
      return response.json();
    };
    const listed = async (revision = "") =>
      (
        await get(
          `plan-list?view=attention${revision && `&revision=${revision}`}`,
        )
      ).items.map(({ id }) => id);
    const wrong = async () => [
      await listed(),
      (await get("record-in-version?id=plan%3AP1")).issues.map((i) => i.kind),
    ];
    const save = (revision, id, links, more) =>
      studio.savePlanItem(
        app.service,
        revision,
        {
          ...newPlanItem(id),
          title: id,
          acceptance: "It is seen.",
          links,
          ...more,
        },
        "Add " + id,
        new AbortController().signal,
        undefined,
        "Test",
      );
    await charge(true);
    const planned = await save("", "P1", [
      { kind: "depends-on", target: "source:pay.pym#charge" },
    ]);
    assert.deepEqual(await wrong(), [[], []]);
    const { linked } = await app.service.knowledge.looking;
    const heard = new Promise((resolve) => {
      const off = studio.subscribe(app.service, (event) => {
        if (event.kind !== "designs" || event.known.linked === linked) return;
        off();
        resolve();
      });
    });
    await charge(false);
    await heard;
    const isChanged = [["plan:P1"], ["changed-target"]];
    assert.deepEqual(await wrong(), isChanged);
    await save(planned.id, "P2", []);
    assert.deepEqual(await wrong(), isChanged);
    // Asked again with nothing new, it does not read the designs again.
    const { host } = app.service.sources,
      { project } = host;
    let reads = 0;
    host.project = () => (reads++, project());
    assert.deepEqual(await listed(), ["plan:P1"]);
    assert.equal(reads, 0);
    // At once, before any watch has said a word.
    await charge(true);
    assert.deepEqual(await wrong(), [[], []]);
    // An earlier version of the plan is judged by the designs of now as well.
    for (const [answer, found] of [
      [false, ["plan:P1"]],
      [true, []],
    ]) {
      await charge(answer);
      assert.deepEqual(await listed(planned.id), found);
    }
    // What an import did not find can come later, also to a folder of which
    // the project's rules read nothing by themselves.
    await put(
      "pay.pym",
      'import "vendor/extra.pym"; flow charge() -> Bool { return true; }',
    );
    assert.deepEqual(await listed(), ["plan:P1"]);
    await mkdir(join(dir, "vendor"));
    await put("vendor/extra.pym", "flow extra() -> Bool { return true; }");
    assert.deepEqual(await wrong(), [[], []]);
    // What several rest on is one cause, by its name, however many they are.
    const { revision } = await get("plan-list?view=all");
    await save(revision, "P3", [
      { kind: "depends-on", target: "source:pay.pym#charge" },
    ]);
    await charge(false);
    const { total, causes } = await get(
      "plan-list?view=attention&withCauses=1&limit=3",
    );
    assert.equal(total, 2);
    assert.deepEqual(causes, {
      lines: [
        {
          id: "plan:P1",
          name: "P1",
          brief: "the design pay.pym changed, in charge",
          more: 0,
          resting: 2,
        },
      ],
      counts: { changed: 1 },
    });
    // Each thing wrong with a record counts, not only its worst: one to
    // decide, and the two that changed under it and another.
    const fee = (n) =>
      put("fee.pym", `flow fee() -> Bool { let n = ${n}; return true; }`);
    await fee(1);
    const onBoth = ["pay.pym#charge", "fee.pym#fee"].map((of) => ({
      kind: "depends-on",
      target: "source:" + of,
    }));
    const { revision: before } = await get("plan-list?view=all");
    const { id: decided } = await save(before, "D1", onBoth.slice(0, 1), {
      kind: "decision",
      status: "proposed",
    });
    await save(decided, "R1", onBoth);
    await put("pay.pym", "flow charge() -> Bool { return 1 == 2; }");
    await fee(2);
    const every = await get("plan-list?view=attention&withCauses=1&limit=3");
    assert.equal(every.total, 4);
    assert.deepEqual(every.causes.counts, { undecided: 1, changed: 2 });
    assert.deepEqual(
      every.causes.lines.map((l) => [l.brief, l.more, l.resting]),
      [
        ["to be decided", 0, 1],
        ["the design pay.pym changed, in charge", 0, 4],
        ["the design fee.pym changed, in fee", 0, 1],
      ],
    );
    // Where writing them breaks off, nothing is answered from what is left.
    const { revision: now } = await get("plan-list?view=all");
    await save(now, "R2", [], { acceptance: "" });
    const held = {};
    const wrongNow = (withoutCheck) =>
      answerPlan(
        app.service,
        held,
        {
          what: "list",
          ask: { view: "attention", offset: 0, limit: 9, withoutCheck },
        },
        new AbortController().signal,
      );
    assert.equal((await wrongNow(false)).total, 4);
    const { db } = held.plan.standing.store;
    db.exec(
      "CREATE TEMP TRIGGER full BEFORE INSERT ON wrong BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    await assert.rejects(wrongNow(true), /full/);
    db.exec("DROP TRIGGER temp.full");
    assert.equal((await wrongNow(false)).total, 4);
    await closePlan(held);
    // What the open version dropped is told to those still to be built that rest
    // on it: once, where the whole and its part were dropped, and not to what
    // was dropped with it or only supports it.
    const version = (action, given) =>
      changePlanVersion({ root: dir, action, ...given });
    const on = (kind, ...to) => to.map((target) => ({ kind, to: target }));
    await version("start", {
      id: "v1",
      items: [
        { title: "Whole", item: "W" },
        { title: "Piece", item: "W1", parent: "W" },
        { title: "Left piece", item: "W2", parent: "W" },
        { title: "Both", item: "X", connections: on("depends-on", "W", "W1") },
        { title: "Backs", item: "Z", connections: on("supports", "W") },
      ].map((item) => ({ kind: "module", ...item })),
    });
    const toldOf = async () =>
      (
        await get("plan-list?view=attention&withCauses=1&limit=20")
      ).causes.lines.filter(({ brief }) => brief.includes("dropped"));
    assert.deepEqual(await toldOf(), []);
    for (const item of ["W", "W1"])
      await version("drop", { item, reason: "Too much" });
    assert.deepEqual(await toldOf(), [
      {
        id: "plan:W",
        name: "Left piece",
        brief: "“Whole” was dropped from the version",
        more: 0,
        resting: 2,
      },
    ]);
    await version("replan", { item: "W" });
    assert.deepEqual(
      (await toldOf()).map(({ id, brief }) => [id, brief]),
      [["plan:X", "“Piece” was dropped from the version"]],
    );
    // A whole that another took the place of does not speak for its part.
    await version("plan", { items: [{ item: "W", status: "superseded" }] });
    await version("drop", { item: "W", reason: "Too much" });
    assert.deepEqual(
      (await toldOf()).map(({ id, brief }) => [id, brief]),
      [["plan:X", "“Piece” was dropped from the version"]],
    );
    await version("drop", { item: "X", reason: "Too much" });
    assert.deepEqual(await toldOf(), []);
    // What the version drops is decided by that; the list has each under what
    // is wrong with it, and a row says only what that does not.
    const undecided = async () => {
      const { sections, items } = await get(
        "plan-list?view=attention&limit=20",
      );
      return [
        sections.find(({ name }) => name === "To be decided")?.rows,
        items.find(({ id }) => id === "plan:D2")?.trouble.brief,
      ];
    };
    await version("plan", {
      items: [
        { item: "D2", title: "Free", kind: "decision", status: "proposed" },
      ],
    });
    assert.deepEqual(await undecided(), [1, ""]);
    // What somebody answered to a question about it stands with it, and it is
    // still to be decided.
    const about = {
        root: dir,
        source: "Test",
        by: { name: "Sam", is: "person" },
      },
      { question } = await askQuestion({
        ...about,
        ask: {
          title: "Is it free?",
          situation: "",
          about: [{ of: "record", id: "D2" }],
        },
      });
    assert.deepEqual(await undecided(), [1, ""]);
    await answerQuestion({
      ...about,
      question,
      reply: { words: "For a year" },
    });
    assert.deepEqual(await undecided(), [
      1,
      "Asked “Is it free?”, Sam decided: For a year.",
    ]);
    await version("drop", { item: "D2", reason: "Not now" });
    assert.deepEqual(await undecided(), [undefined, undefined]);
    // Only of an answer that stands, as the question's own page has it: not
    // once the plan has other words for it, or dropped it, nor while new
    // choices wait.
    const claude = { name: "Claude", is: "agent" },
      plan = (...items) => version("plan", { items });
    const ways = {
      REWORDED: (own) =>
        plan({ item: own, title: "Never", status: "accepted" }),
      REPLACED: (own) => plan({ item: own, status: "superseded" }),
      UNPLANNED: async (own) => {
        await plan({ item: own });
        await version("drop", { item: own, reason: "No more" });
      },
      WITHDRAWN: (_, of) => version("drop", { item: of, reason: "No more" }),
      OFFERED: (_, of) =>
        answerQuestion({
          ...about,
          by: claude,
          question: of,
          reply: {
            words: "It is small.",
            choices: [{ title: "A month" }, { title: "A day" }],
          },
        }),
      TOLD: () => undefined,
    };
    const cases = Object.keys(ways);
    await plan(
      ...cases.map((item) => ({
        item,
        title: `${item} is free`,
        kind: "decision",
        status: "proposed",
      })),
    );
    for (const item of cases) {
      const asked = await askQuestion({
        ...about,
        by: claude,
        ask: {
          title: `How long is ${item} free?`,
          situation: "",
          about: [{ of: "record", id: item }],
        },
      });
      await answerQuestion({
        ...about,
        by: { ...about.by, passedOnBy: "Claude" },
        question: asked.question,
        reply: { words: "No" },
      });
      await plan({ item: asked.question, kind: "question" });
      await ways[item](`${asked.question}-answer`, asked.question);
    }
    const { items: rows } = await get("plan-list?view=attention&limit=50");
    const words = (id) =>
      rows.find((row) => row.id === `plan:${id}`)?.trouble.brief;
    assert.deepEqual(
      cases.map((item) => [item, words(item)]),
      cases.map((item) => [
        item,
        item === "TOLD"
          ? "Asked “How long is TOLD free?”, Sam decided (told Claude): No."
          : "",
      ]),
    );
    // The record says the same, from the same reading.
    for (const item of ["TOLD", "OFFERED", "REWORDED"])
      assert.equal(
        (await get(`record-in-version?id=plan:${item}`)).answered?.words,
        item === "TOLD" ? "No" : undefined,
        item,
      );
  } finally {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("draft saving keeps the latest local text, and a failed save or clear never loses it", async () => {
  const draft = (text) => ({
    kind: "document",
    baseRevision: "base",
    label: "Decision",
    document: { path: "decision.md", text },
  });
  const deferred = () => {
    let resolve, reject;
    const promise = new Promise((a, b) => ((resolve = a), (reject = b)));
    return { promise, resolve, reject };
  };
  // Writes settle when the test says; the last persisted value is the latest edit.
  const saved = [];
  const writer = createDraftWriter(7, null, async (version, value) => {
    saved.push(value.document.text);
    return { version: version + 1, draft: value };
  });
  for (const text of ["first", "second", "latest"])
    persistDraft(writer, draft(text));
  await flushDraft(writer);
  assert.equal(saved.at(-1), "latest");
  assert.equal(draftPending(writer), false);

  for (const [name, setup, expected] of [
    [
      "conflict, then discard",
      async () => {
        const result = deferred(),
          started = deferred(),
          w = createDraftWriter(
            0,
            null,
            () => (started.resolve(), result.promise),
          );
        persistDraft(w, draft("before conflict"));
        await started.promise;
        result.reject(Error("Another session changed this draft"));
        await flushDraft(w);
        persistDraft(w, draft("local work"));
        await assert.rejects(clearDraft(w), /local content is still available/);
        return w;
      },
      "local work",
    ],
    [
      "failed clear",
      async () => {
        const w = createDraftWriter(4, draft("keep this"), () =>
          Promise.reject(Error("Disk unavailable")),
        );
        await assert.rejects(clearDraft(w), /could not be cleared/);
        return w;
      },
      "keep this",
    ],
    [
      "adapter throws",
      async () => {
        const w = createDraftWriter(0, null, () => {
          throw Error("Persistence unavailable");
        });
        persistDraft(w, draft("still local"));
        await flushDraft(w);
        return w;
      },
      "still local",
    ],
  ]) {
    const w = await setup();
    assert.equal(w.value.document.text, expected, name);
    assert.equal(draftBlocked(w), true, name);
  }
});

test("the code graph shows a folder's children with their links counted, a file's declarations, and what a declaration touches", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pym-studio-graph-"));
  let app, fresh;
  try {
    await cp(
      new URL("fixtures/acceptance/sample/service", import.meta.url),
      join(dir, "service"),
      { recursive: true },
    );
    // The module and its file have identical ranges without a final newline.
    await mkdir(join(dir, "📦"));
    await writeFile(join(dir, "📦", "lib.rs"), "mod child { pub fn run() {} }");
    for (const [path, text] of Object.entries({
      "ui/parts/box.ts":
        "export function box(n: number) {\n  return n;\n}\nexport const go = (x: any) => x.start();\n",
      "ui/page.ts":
        'import { box } from "./parts/box";\nexport function page() {\n  return box(1) + box(2);\n}\n',
      // Either module may be `client`, and neither was downloaded.
      "away/go.mod":
        "module example.com/away\n\ngo 1.22\n\nrequire (\n\texample.org/client-go v1.0.0\n\texample.net/client v1.0.0\n)\n",
      "away/go.sum":
        "example.org/client-go v1.0.0 h1:a=\nexample.net/client v1.0.0 h1:b=\n",
      "away/c.go":
        'package away\n\nimport (\n\t"example.org/client-go"\n\t"example.net/client"\n)\n\nfunc use() { client.New() }\n',
      "deep/only/one.ts": "export const one = 1;\n",
      "deep/only/two.ts":
        "export const two = 2;\nexport function start() {\n  return 1;\n}\nexport function total() {\n  return 1;\n}\n",
      // One name in many folders, and paths of which one ends as another is.
      ...Object.fromEntries(
        ["", ...Array.from({ length: 12 }, (_, i) => `x${i}/`), "z/"].map(
          (at) => [`many/${at}index.ts`, "export function load() {}\n"],
        ),
      ),
      "many/orders.ts": "export const orders = 1;\n",
      "many/app/many/orders.ts": "export const orders = 2;\n",
      "many/café.ts": "export const a = 1;\n",
      "many/Über.ts": "export const b = 1;\n",
      // A name that every object has.
      "constructor/none.ts": "export {};\n",
      "ui/test/box.test.ts": 'import { box } from "../parts/box";\nbox(3);\n',
    })) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    await executeGraph({ command: "index", root: dir });
    app = await startStudio({ path: dir });
    const get = async (path) => {
      const response = await fetch(
        new URL("/api/code-graph/" + path, app.url),
        {
          headers: { Authorization: "Bearer " + app.token },
        },
      );
      assert.equal(response.status, 200);
      return response.json();
    };
    const { nodes } = await get("folder?dir=📦");
    assert.deepEqual(
      nodes.map((n) => n.label),
      ["lib.rs"],
    );
    const rust = await get("file?path=" + encodeURIComponent(nodes[0].path));
    assert.deepEqual(
      rust.symbols.map((s) => s.name),
      ["child", "run"],
    );
    assert.equal(rust.symbols[1].parent, rust.symbols[0].id);
    const folder = await get("folder?dir=service");
    // The search over everything looks where one is: in a folder, or a file.
    const search = async (under, q) => {
      const asks = new URLSearchParams({ in: "code", under, q });
      const answer = await fetch(new URL("/api/search?" + asks, app.url), {
        headers: { Authorization: "Bearer " + app.token },
      });
      assert.equal(answer.status, 200);
      return (await answer.json()).items;
    };
    const under = async (path, q) =>
      (await search(path, q)).map(({ file, id }) => [file, !!id]);
    const priced = "service/pricing/total.go";
    for (const [path, q, found] of [
      ["service", "ComputeTotal", [[priced, true]]],
      [priced, "ComputeTotal", [[priced, true]]],
      ["pricing", "ComputeTotal", []],
      ["service/pricing", "total.go", [[priced, false]]],
      ["service/pricing", "main.go", []],
      // Where twelve other folders have it as well.
      ["many/z", "index.load", [["many/z/index.ts", true]]],
      // After a miss, what has that name there.
      ["many/z", "old.load", [["many/z/index.ts", true]]],
      // As it is written, and without its accents.
      ["", "café.ts", [["many/café.ts", false]]],
      ["", "cafe.ts", [["many/café.ts", false]]],
      ["", "Über.ts", [["many/Über.ts", false]]],
      // A place says itself where it is.
      ["service/pricing", "service/main.go:9", [["service/main.go", true]]],
      // The way to the folder is no reason to find all that is in it: this is
      // the package.
      ["service/pricing", "pricing", [["service/pricing/cart.go", true]]],
    ])
      assert.deepEqual(await under(path, q), found, `${q} in ${path}`);
    // The whole path is that file and no other; of its end several may be
    // meant, the shortest first and none for certain.
    const places = async (q) =>
      (await search("", q)).map(({ at, exact }) => [at, !!exact]);
    assert.deepEqual(await places("many/orders.ts:1"), [
      ["many/orders.ts:1", true],
    ]);
    assert.deepEqual((await places("index.ts:1")).slice(0, 3), [
      ["many/index.ts:1", false],
      ["many/z/index.ts:1", false],
      ["many/x0/index.ts:1", false],
    ]);
    // The next index is without them.
    await rm(join(dir, "many"), { recursive: true });
    assert.deepEqual(
      folder.nodes.map((n) => [n.label, n.type, n.files]),
      [
        ["main.go", "file", 1],
        ["pricing", "dir", 3],
      ],
    );
    // Returning to a page after the folder shrinks still counts its entries.
    const pastEnd = await get("folder?dir=service&page=2");
    assert.deepEqual(pastEnd.nodes, []);
    assert.equal(pastEnd.more, folder.nodes.length);
    const links = await get("folder-links?dir=service");
    assert.ok(folder.snapshot);
    assert.equal(links.snapshot, folder.snapshot);
    assert.deepEqual(await get("folder?dir=service&anchor=pricing"), {
      ...folder,
      page: 1,
    });
    assert.deepEqual(
      await get("folder-links?dir=service&anchor=pricing"),
      links,
    );
    const calls = links.edges.find(
      (e) => e.from === "main.go" && e.to === "pricing" && e.kind === "calls",
    );
    assert.ok(calls && calls.class === "resolved" && calls.count >= 3);
    const file = await get("file?path=service/main.go");
    assert.deepEqual(
      file.symbols.map((s) => [s.name, s.kind, s.line]),
      [
        ["main", "package", 1],
        ["main", "function", 9],
      ],
    );
    const main = file.symbols.find((s) => s.kind === "function");
    assert.ok(
      file.edges.some(
        (e) => e.from === main.id && e.to.startsWith("file:service/pricing/"),
      ),
    );
    // A folder that is all there is is gone through, where that is asked for.
    const entered = await get("folder?enter=1&dir=deep");
    assert.deepEqual(
      [entered.dir, entered.nodes.map(({ label }) => label)],
      ["deep/only", ["one.ts", "two.ts"]],
    );
    assert.equal((await get("folder-links?enter=1&dir=deep")).dir, "deep/only");
    assert.equal((await get("folder?enter=1&dir=service")).dir, "service");
    // A line of it that the file has twice is not known by its words.
    const two = await get("file?path=deep/only/two.ts"),
      { id: inTwo } = two.symbols.find(({ name }) => name === "total"),
      ofTwo = await get("source?id=" + encodeURIComponent(inTwo));
    assert.deepEqual([ofTwo.line, ofTwo.repeated], [5, [6, 7]]);
    // The columns beside a file: names at both ends, tests apart, and what is
    // not known with its line and why.
    const beside = await get("file-ties?path=service/main.go");
    const used = beside.uses.files.find(
      ({ path }) => path === "service/pricing/total.go",
    );
    assert.deepEqual(
      used.names.map(({ name, with: joined }) => [name, joined]),
      [
        [
          "ComputeTotal",
          [{ id: main.id, name: "main", kind: "calls", links: 1 }],
        ],
      ],
    );
    assert.ok(beside.libraries.calls >= 1);
    assert.match(beside.libraries.names.join(), /Println/);
    // What a command could bring is told where it is missing, and only there.
    assert.deepEqual(beside.hints, {});
    const { hints } = await get("file-ties?path=away/c.go");
    assert.deepEqual(
      [hints.goImport.reason, hints.goImport.line],
      ["dependency-not-downloaded", 8],
    );
    assert.equal(commandFor("go"), "go mod download");
    assert.equal(commandFor("typescript"), undefined);
    const [box, go] = (await get("file?path=ui/parts/box.ts")).symbols;
    const boxTies = await get("file-ties?path=ui/parts/box.ts");
    assert.deepEqual(
      boxTies.usedBy.files.map(({ path, names }) => [
        path,
        names.flatMap(({ name, with: joined }) =>
          joined
            .filter(({ kind }) => kind === "calls")
            .map(({ id, links }) => [name, id, links]),
        ),
      ]),
      [["ui/page.ts", [["page", box.id, 2]]]],
    );
    assert.deepEqual(
      [boxTies.tests.total, boxTies.tests.files],
      [1, ["ui/test/box.test.ts"]],
    );
    const [open] = boxTies.notKnown.first;
    assert.deepEqual(
      [open.id, open.within, open.kind, open.line, open.reasons.length],
      [go.id, "go", "calls", 4, 1],
    );
    // Said in words; what has none is said to be open, with its term.
    assert.match(
      whyNotKnown(open.reasons, "typescript").why,
      /what kind of value this belongs to/,
    );
    assert.deepEqual(whyNotKnown(["a-new-term"]), {
      why: "Where this leads could not be settled.",
      terms: ["a-new-term"],
    });
    // A folder's: by the place outside it that a person would name.
    const parts = await get("folder-ties?dir=ui/parts");
    assert.deepEqual(
      parts.usedBy.places.map((place) => [place.path, place.with]),
      [["ui/page.ts", ["box.ts"]]],
    );
    assert.deepEqual(parts.tests.files, ["ui/test/box.test.ts"]);
    assert.deepEqual(
      (await get("folder-ties?dir=service/pricing")).usedBy.places.map(
        ({ path }) => path,
      ),
      ["service/main.go"],
    );
    // A folder's page, before there is a plan: what is in it, what others use
    // of it and who they are, without the tests.
    const bare = await get("folder-page?dir=ui&order=name");
    assert.deepEqual(
      bare.entries.map((e) => [e.path, e.type, e.names, e.namesTotal]),
      [
        ["ui/parts", "dir", ["box"], null],
        ["ui/test", "dir", [], null],
        ["ui/page.ts", "file", [], 0],
      ],
    );
    assert.deepEqual(bare.entries[0].usedBy, [{ path: "ui/page.ts" }]);
    assert.deepEqual(
      [bare.files, bare.folders, bare.total, bare.hasPlan, bare.noCode],
      [3, 2, 3, false, null],
    );
    const focus = `focus?id=${encodeURIComponent(main.id)}&direction=out&depth=1`;
    const touches = await get(focus);
    const total = touches.nodes.find((n) => n.name === "ComputeTotal");
    assert.equal(total?.file, "service/pricing/total.go");
    const callers = await get(
      `focus?id=${encodeURIComponent(total.id)}&direction=in&depth=1`,
    );
    assert.equal(callers.nodes.find((n) => n.id === main.id)?.hop, 1);
    const path = await get(
      `path?from=${encodeURIComponent(main.id)}&to=${encodeURIComponent(total.id)}`,
    );
    assert.equal(path.found, true);
    assert.deepEqual(
      path.nodes.map((n) => n.name),
      ["main", "ComputeTotal"],
    );
    // The next index updates both the declaration line and the folder counts.
    const main_go = join(dir, "service", "main.go");
    await writeFile(
      main_go,
      "\n" +
        (await readFile(main_go, "utf8")).replace(
          "\tfmt.Println(pricing.ComputeTotal(cart.Items()))\n",
          "",
        ),
    );
    await executeGraph({ command: "index", root: dir });
    const refreshed = await get(focus);
    assert.equal(refreshed.nodes.find((n) => n.id === main.id)?.line, 10);
    const updated = await get("folder-links?dir=service");
    assert.notEqual(updated.snapshot, folder.snapshot);
    assert.equal(updated.snapshot, (await get("folder?dir=service")).snapshot);
    const fewer = updated.edges.find(
      (e) => e.from === "main.go" && e.to === "pricing" && e.kind === "calls",
    );
    assert.equal(fewer.count, calls.count - 2);
    // The plan over the graph: what each planned item links to, and what is
    // planned with no code yet.
    const post = async (path, data) => {
      const response = await fetch(
        new URL("/api/code-graph/" + path, app.url),
        {
          method: "POST",
          headers: {
            Authorization: "Bearer " + app.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(data),
        },
      );
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    // The plan over one level: what its nodes hold, from the server.
    const pricing = {
      type: "folder",
      dir: "service/pricing",
      nodes: ["cart.go", "tax.go", "total.go"],
    };
    const level = (asked) => post("plan-level", { level: asked });
    assert.equal(
      (await level({ type: "folder", dir: "", nodes: ["service"] })).version,
      null,
    );
    const writer = {
      origin: { machine: "m", actor: "a", author: "Plan Tester" },
      now: () => "2026-12-05T12:00:00.000Z",
    };
    const options = { root: dir, writer };
    await createRequirement({
      ...options,
      id: "R1",
      title: "Price the cart",
      text: "Totals include tax.",
    });
    await createRequirement({ ...options, id: "R2", title: "Refunds" });
    await changePlanVersion({ ...options, action: "start", id: "v1" });
    await changePlanVersion({
      ...options,
      action: "plan",
      items: [{ item: "R1" }, { item: "R2" }],
    });
    await createCodeLink({
      ...options,
      record: "R1",
      selector: "ComputeTotal",
    });
    const plan = await level(pricing);
    assert.equal(plan.versionsTotal, 1);
    assert.deepEqual(plan.versions, [
      { id: "v1", title: "", status: "open", items: 2 },
    ]);
    assert.deepEqual(await get("versions?offset=1"), {
      versions: [],
      versionsTotal: 1,
    });
    assert.deepEqual(
      [plan.version.progress.total, plan.version.progress.built],
      [2, 1],
    );
    assert.deepEqual(plan.nodes["total.go"].items, 1);
    assert.equal(plan.nodes["total.go"].list[0].item, "R1");
    assert.deepEqual(
      plan.toBuild.map((i) => i.item),
      ["R2"],
    );
    const r1 = await get("plan-item?item=R1");
    assert.equal(r1.note, "Totals include tax.");
    assert.deepEqual(await get("plan-item?item=R3&version=v1"), {
      absentFromVersion: "v1",
    });
    // Planning from the graph writes ordinary records into the open version.
    const planned = await post("plan-here", {
      title: "Tax table",
      kind: "module",
      note: "Rates per region.",
      group: "service/pricing",
      path: "service/pricing",
      connect: { kind: "supports", to: "R1" },
    });
    assert.equal(planned.item, "R3");
    await post("plan-edit", {
      item: "R2",
      note: "Refund once, in full.",
      connect: { kind: "depends-on", to: "R3" },
    });
    const after = await level(pricing);
    // Planned in this folder: drawn here, connected to the code it supports.
    assert.deepEqual(
      after.planned.map((i) => [i.item, i.kind, i.group]),
      [["R3", "module", "service/pricing"]],
    );
    assert.deepEqual(after.connections, [
      { from: "plan:R3", to: "total.go", kinds: { supports: 1 } },
    ]);
    // At the project, it is a tag on the folder that holds it.
    const project = await level({
      type: "folder",
      dir: "",
      nodes: ["service"],
    });
    assert.deepEqual(project.nodes.service.items, 2);
    assert.deepEqual(project.planned, []);
    // Drift compares planned connections between built items only.
    const drift = await get("drift");
    assert.deepEqual(
      [drift.compared, drift.missing, drift.unplanned],
      [0, [], []],
    );
    assert.deepEqual(drift.totals, {
      unplanned: 0,
      missing: 0,
      unconfirmed: 0,
    });
    const r2 = await get("plan-item?item=R2");
    assert.equal(r2.note, "Refund once, in full.");
    assert.equal(r2.connectionsTotal, r2.connections.length);
    assert.deepEqual(r2.connections, [
      { direction: "out", kind: "depends-on", target: "plan:R3" },
    ]);
    // Planned where no code is yet: drawn at the level that would hold it.
    await post("plan-here", {
      title: "Billing",
      kind: "module",
      group: "",
      path: "billing",
    });
    const ahead = await level({ type: "folder", dir: "", nodes: ["service"] });
    assert.deepEqual(
      ahead.planned.map((i) => i.title),
      ["Billing"],
    );
    // Shown as well from the folder that Studio went on into.
    const within = await level({
      type: "folder",
      dir: "service",
      nodes: ["main.go", "pricing"],
      from: "",
    });
    assert.deepEqual(
      within.planned.map((i) => i.title),
      ["Billing"],
    );
    // Two at once are two records: neither writes over the other.
    await Promise.all(
      ["Stock", "Till"].map((title) =>
        post("plan-here", {
          title,
          kind: "module",
          group: "shop",
          path: "shop",
        }),
      ),
    );
    const both = await level({ type: "folder", dir: "", nodes: ["service"] });
    assert.deepEqual(both.planned.map((i) => `${i.group}: ${i.title}`).sort(), [
      ": Billing",
      "shop: Stock",
      "shop: Till",
    ]);
    // One that is sent twice with its key is added once.
    const twice = await Promise.all(
      [false, true].map((again) =>
        post("plan-here", {
          title: "Shelf",
          kind: "module",
          group: "shop",
          path: "shop",
          once: { key: "shelf", again },
        }),
      ),
    );
    assert.equal(twice[0].item, twice[1].item);
    assert.deepEqual(
      (
        await level({ type: "folder", dir: "", nodes: ["service"] })
      ).planned.filter((i) => i.title === "Shelf").length,
      1,
    );
    // Its state in the version one looks at is the list's, however many
    // versions it was carried through before.
    for (let next = 2; next <= 21; next++)
      await changePlanVersion({
        ...options,
        action: "finish",
        next: { id: `v${next}` },
        rest: "carry",
        reason: "later",
      });
    await createCodeLink({
      ...options,
      record: "R2",
      selector: "ComputeTotal",
    });
    const listed = (await level(pricing)).nodes["total.go"].list,
      carried = await get("plan-item?item=R2&version=v21");
    assert.equal(listed.find((i) => i.item === "R2").state, "built");
    assert.deepEqual(carried.inVersion, { state: "built" });
    assert.equal(carried.versions.at(-1).version, "v21");
    // The folder's page with the plan: a record is counted where its code is
    // now, by how it stands now, whichever version it was made in. R1 was
    // finished with the first; R2 has code in two folders; that of R4 is
    // changed after, and that of R5 taken away.
    for (const [record, selector] of [
      ["R2", "box"],
      ["R4", "one"],
      ["R5", "start"],
    ])
      await createCodeLink({ ...options, record, selector });
    await writeFile(
      join(dir, "deep/only/one.ts"),
      "// SPDX-License-Identifier: MIT\n// The first. It says more.\n\nexport const one = 11;\n",
    );
    await writeFile(join(dir, "deep/only/two.ts"), "export const two = 2;\n");
    await executeGraph({ command: "index", root: dir });
    const top = await get("folder-page?dir=");
    const stands = ({ slates = [] }) =>
      slates.map(({ id, state, drift }) =>
        [id.slice(5), state, ...(drift ? ["drift"] : [])].join(" "),
      );
    assert.deepEqual(
      top.entries.map(({ path, records }) => [path, ...stands(records)]),
      [
        ["service", "R1 built", "R2 built"],
        ["ui", "R2 built"],
        ["deep/only", "R4 built drift"],
        ["away"],
        ["📦"],
        ["constructor"],
      ],
    );
    assert.equal(top.records.total, 3);
    // What nobody uses is known by its own first names; the records by theirs,
    // each with how what it says begins.
    assert.deepEqual(top.entries[2].names, ["one", "two"]);
    const { total: recordsThere, items: there } = await get(
      "folder-records?path=service",
    );
    assert.equal(recordsThere, 2);
    // A page that is gone is the last there is.
    const pastThem = await get("folder-records?path=service&offset=20");
    assert.deepEqual([pastThem.offset, pastThem.items.length], [0, 2]);
    assert.deepEqual(
      there.map(({ id, state, gist }) => [id, state, gist]),
      [
        ["plan:R1", "built", "Totals include tax."],
        ["plan:R2", "built", "Refund once, in full."],
      ],
    );
    assert.equal(
      (await get("folder-records?path=ui/parts/box.ts")).items[0].id,
      "plan:R2",
    );
    // A file's text comes by itself, and with it whether the file is still
    // that; its declarations with who uses them, what holds them and their
    // records, of the text with that hash.
    const boxText = await get("file-text?path=ui/parts/box.ts"),
      boxNames = await get("file-names?path=ui/parts/box.ts");
    assert.match(boxText.text, /^export function box/);
    assert.deepEqual(
      [boxText.now, boxText.fault, boxNames.hash],
      ["same", null, boxText.hash],
    );
    assert.deepEqual(
      boxNames.names.map((one) => [
        one.name,
        one.line,
        one.endLine,
        ...stands(one.records ?? {}),
      ]),
      [
        ["box", 1, 3, "R2 built"],
        ["go", 4, 4],
      ],
    );
    const { names: inCart } = await get(
        "file-names?path=service/pricing/cart.go",
      ),
      { holder } = inCart.find(({ name }) => name === "items");
    assert.equal(inCart.find(({ id }) => id === holder).name, "Cart");
    assert.deepEqual(boxNames.names[0].users, {
      first: "ui/page.ts",
      files: 1,
      tests: 1,
    });
    assert.deepEqual(
      [boxNames.usedBy, boxNames.tests, boxNames.records.total],
      [["ui/page.ts"], 1, 1],
    );
    const ofBox = "folder-records?path=ui/parts/box.ts&id=";
    assert.equal((await get(ofBox + boxNames.names[0].id)).total, 1);
    assert.equal((await get(ofBox + boxNames.names[1].id)).total, 0);
    const boxFile = join(dir, "ui/parts/box.ts");
    await writeFile(boxFile, boxText.text + "// more\n");
    assert.equal((await get("file-text?path=ui/parts/box.ts")).now, "changed");
    await writeFile(boxFile, boxText.text);
    assert.equal((await get("file-text?path=ui/none.ts")).text, null);
    assert.deepEqual(stands(top.noCode), [
      "R3 planned",
      "R5 unverified drift",
      "R6 planned",
      "R7 planned",
    ]);
    // Within it: of a file the first sentence of its comment, else its own
    // names where nobody uses any. No version waits for code here alone.
    const inside = await get("folder-page?dir=deep");
    assert.deepEqual(
      [inside.dir, inside.noCode, inside.readAt === top.readAt],
      ["deep/only", null, true],
    );
    assert.deepEqual(
      inside.entries.map((e) => [e.id, e.note, e.names, e.records.total]),
      [
        ["one.ts", "The first.", [], 1],
        ["two.ts", null, [], 0],
      ],
    );
    // One that gets code later is looked up by itself; the code does not have
    // the connection that is planned for it.
    await createCodeLink({ ...options, record: "R3", selector: "two" });
    assert.deepEqual(
      (await get("folder-page?dir=deep")).entries.map((e) => stands(e.records)),
      [["R4 built drift"], ["R3 built drift"]],
    );
    // Those that differ are found by themselves, wherever their code is.
    const apart = await get("folder-records?path=&differs=1");
    assert.deepEqual(
      [apart.total, apart.items.map(({ id }) => id).sort()],
      [2, ["plan:R3", "plan:R4"]],
    );
    // However many there are without code, those with code are named.
    await changePlanVersion({
      ...options,
      action: "plan",
      items: Array.from({ length: 121 }, (_, i) => ({
        item: `W${i}`,
        title: `Wish ${i}`,
      })),
    });
    const many = await get("folder-page?dir=");
    assert.deepEqual(
      [stands(many.entries[2].records).sort(), many.noCode.slates],
      [["R3 built drift", "R4 built drift"], undefined],
    );
    // Without its index a Studio that is open knows no more than one that is
    // started then: not which records have code.
    const withoutIndex = async () => {
      for (const end of ["", "-wal", "-shm"])
        await rm(storagePath(dir, "graph") + end, { force: true });
      const gone = await get("folder-page?dir=");
      return [gone.early, gone.total, gone.records.total, gone.noCode];
    };
    assert.deepEqual(await withoutIndex(), [true, 0, 0, null]);
    // What was read of one index does not go with another made anew.
    const madeAnew = async () => {
      await executeGraph({ command: "index", root: dir });
      return (await get("folder?dir=service")).snapshot;
    };
    const earlier = await madeAnew();
    await withoutIndex();
    assert.notEqual(await madeAnew(), earlier);
    // Also the very first two: the second goes into the version that the first
    // began.
    await app.close();
    fresh = await mkdtemp(join(tmpdir(), "pym-first-"));
    app = await startStudio({ path: fresh });
    const ask = async (path, body) => {
      const answer = await fetch(new URL(`/api/${path}`, app.url), {
        method: "POST",
        headers: {
          authorization: `Bearer ${app.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      });
      return [answer.status, await answer.json()];
    };
    const first = await Promise.all(
      ["One", "Two"].map((title) =>
        ask("code-graph/plan-here", { title, kind: "module", group: "a" }),
      ),
    );
    assert.deepEqual(
      first.map(([status, { version }]) => [status, version]),
      [
        [200, "v1"],
        [200, "v1"],
      ],
      JSON.stringify(first),
    );
    // Without a code index it is not known which records have code.
    const unread = await fetch(
      new URL("/api/code-graph/folder-page?dir=", app.url),
      { headers: { authorization: `Bearer ${app.token}` } },
    ).then((answer) => answer.json());
    assert.deepEqual(
      [unread.total, unread.readAt, unread.hasPlan, unread.early],
      [0, null, true, true],
    );
    assert.equal(unread.noCode, null);
    // A new record is not taken back once it was moved to another group.
    const { id: noId, ...blank } = newPlanItem("");
    const [, added] = await ask("architecture/plan", {
      revision: "",
      item: { id: noId, ...blank, title: "Three" },
      label: "Add: Three",
      into: { version: "v1", group: "a" },
      once: { key: randomUUID(), again: false },
      answer: "saved",
    });
    assert.equal(added.record, "plan:R3");
    const undo = (expectedEntry) =>
      ask("plan-versions/remove-record", {
        item: "R3",
        expectedHash: added.contentHash,
        expectedEntry,
      });
    const move = (group) =>
      changePlanVersion({
        root: fresh,
        action: "plan",
        items: [{ item: "R3", group }],
      });
    await move("b");
    const [refused, why] = await undo(added.entry);
    assert.equal(refused, 409);
    assert.match(why.error, /^R3 changed its place in the plan since; nothing/);
    assert.equal((await undo(null))[0], 409);
    // Who uses something is known where no file imports anything as well.
    for (const [path, text] of [
      ["go.mod", "module example.com/small\n\ngo 1.22\n"],
      ["a.go", "package small\n\nfunc A() int { return 4 }\n"],
      ["b.go", "package small\n\nfunc B() int { return A() }\n"],
      [
        "d.go",
        "package small\n\ntype T struct{}\n\nfunc (list *T) list() {}\n",
      ],
      [
        "cases.ts",
        `class Box {
  @tag("list")
  list() { return 1; }
  @part({
    selector: "wide", // wide
  })
  wide() { return 2; }
  @near near() { return 3; }
  #open() { return 4; } open() { return this.#open(); }
  "by-hand"() { return 5; }
}
export const first = "second", second = 2;
`,
      ],
      ["c.go", "package small\r\n\r\nfunc C() int {\r\n\treturn 1\n}\r\n"],
    ])
      await writeFile(join(fresh, path), text);
    await executeGraph({ command: "index", root: fresh });
    // Its lines and places are the same with the line ends of Windows.
    const { names: inC } = await get("file-names?path=c.go");
    assert.deepEqual(
      inC
        .filter(({ name }) => name === "C")
        .map((one) => [one.line, one.column, one.endLine, one.endColumn]),
      [[3, 0, 5, 1]],
    );
    assert.equal((await get("file-text?path=c.go")).now, "same");
    // A name stands where it is declared, and not where the same word is in
    // what decorates it, in a text, a comment or another declaration.
    const placesIn = async (path) =>
      Object.fromEntries(
        (await get("file-names?path=" + path)).names.map(({ name, named }) => [
          name,
          named && [named.line, named.column],
        ]),
      );
    assert.deepEqual(await placesIn("cases.ts"), {
      Box: [1, 6],
      list: [3, 2],
      wide: [7, 2],
      near: [8, 8],
      "#open": [9, 2],
      open: [9, 24],
      // The index calls it with its quotes.
      '"by-hand"': [10, 2],
      first: [12, 13],
      second: [12, 31],
    });
    assert.deepEqual((await placesIn("d.go")).list, [5, 15]);
    for (const [text, name, at] of [
      // A lifetime opens no text, and a letter in quotes is one.
      ["impl<'a> Show<'a> for Held<'a> {}", "Held", 22],
      ["unsafe impl<'a, T: 'static> Held<'a, T> {}", "Held", 28],
      ["#[sep = '('] fn split() {}", "split", 16],
      [
        '#[doc = "it\'s split"]\n// split\npub(crate) fn split() {}',
        "split",
        45,
      ],
      ["@say('split it (') split() {}", "split", 19],
      ["[split]() {}", "split", 1],
      ["other() {}", "split", null],
      ["other() {}", "", null],
    ])
      assert.equal(
        placeOfName(text, { start: 0, end: text.length, name }),
        at,
        text,
      );
    const { names: inA } = await get("file-names?path=a.go");
    assert.deepEqual(inA.find(({ name }) => name === "A").users, {
      first: "b.go",
      files: 1,
      tests: 0,
    });
    await move("a");
    assert.equal((await undo(added.entry))[0], 200);
    // A page that asks while Studio closes begins no reader that nobody ends.
    const reader = codeGraphJobs(dir);
    await closeCodeGraph(reader);
    await assert.rejects(
      readCodeGraph(reader, { op: "status" }, new AbortController().signal),
      { status: 503, message: "Studio is closing" },
    );
    assert.equal(reader.worker, null);
  } finally {
    await app?.close();
    if (fresh) await rm(fresh, { recursive: true, force: true });
    await rm(dir, { recursive: true, force: true });
  }
});
