// SPDX-License-Identifier: MIT
// Plan links report changes to their targets: since the link was added
// ("never reviewed") or since the plan reviewed it ("reviewed").
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { indexArchitecture } from "../dist/architecture/model.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { openArchitectureWork } from "../dist/architecture/work.js";
import { linkComparisonBase } from "../dist/architecture/schema.js";
import * as studio from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import { architectureHead } from "../dist/architecture/access.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import {
  readStoreRevisionView,
  readStoreViewAsync,
} from "../dist/architecture/store.js";

const signal = new AbortController().signal;
const planPath = "architecture/plan.json";
const item = (id, title, links = [], extra = {}) => ({
  ...newPlanItem(id),
  kind: links.length ? "requirement" : "decision",
  title,
  owner: "w2h",
  status: "accepted",
  acceptance: "observable",
  links: links.map((target) => ({ kind: "depends-on", target })),
  ...extra,
});
const edit = (id) => ({ document: planPath, originalId: id });
const neverReviewed = /since this link was added \(never reviewed\)/;
async function withService(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-link-review-"));
  let app = studio.createStudioService(root);
  try {
    await run({
      app,
      root,
      save: async (base, it, target) =>
        (
          await studio.savePlanItem(
            app,
            base,
            it,
            "w2h " + it.id,
            signal,
            target,
          )
        ).id,
      record: async (rev, id) =>
        (await queries.architectureRecord(app.architecture, rev, "plan:" + id))
          .data,
      issues: async (rev, id) =>
        (
          await queries.architectureWork(app.architecture, app.sources, rev)
        ).filter((i) => i.id === "plan:" + id),
      restart: async () => {
        await studio.close(app);
        app = studio.createStudioService(root);
        return app;
      },
    });
  } finally {
    await studio.close(app);
    await rm(root, { recursive: true, force: true });
  }
}
const summary = (issues) =>
  issues.map((i) => [i.kind, i.linkReview, i.target]).sort();

test("a link reports target changes since it was added until the plan reviews it", () =>
  withService(async ({ app, save, record, issues }) => {
    const r1 = await save("", item("dec-a", "Retain keys for 24h"));
    const r2 = await save(
      r1,
      item("req-b", "Duplicates rejected", ["plan:dec-a"]),
    );
    // Saved with no base revision: the baseline is the current head.
    const r3 = await save(
      "",
      item("req-c", "Duplicates counted", ["plan:dec-a"]),
    );
    // A link added by editing an existing record.
    const r4 = await save(r3, item("req-d", "Per tenant"));
    const r5 = await save(
      r4,
      item("req-d", "Per tenant", ["plan:dec-a"]),
      edit("req-d"),
    );
    const stored = await record(r5, "req-b");
    assert.equal(stored.linkReviewRevision, undefined);
    assert.deepEqual(stored.linkBaselines, { "plan:dec-a": r1 });
    assert.deepEqual(
      (await queries.architectureRecord(app.architecture, r5, "plan:req-b"))
        .entity.planning.linkBaselines,
      {
        "plan:dec-a": r1,
      },
    );
    assert.deepEqual((await record(r5, "req-c")).linkBaselines, {
      "plan:dec-a": r2,
    });
    assert.deepEqual((await record(r5, "req-d")).linkBaselines, {
      "plan:dec-a": r4,
    });
    assert.deepEqual(await issues(r5, "req-b"), []);

    let rev = await save(
      r5,
      item("dec-a", "Retain keys for 24h", [], { detail: "per tenant" }),
      edit("dec-a"),
    );
    const changed = await issues(rev, "req-b");
    assert.deepEqual(summary(changed), [
      ["changed-target", "never-reviewed", "plan:dec-a"],
    ]);
    assert.match(changed[0].message, neverReviewed);
    rev = await save(
      rev,
      item("dec-a", "Retain keys for 1h", [], { detail: "per tenant" }),
      edit("dec-a"),
    );
    for (const id of ["req-b", "req-c", "req-d"])
      assert.deepEqual(
        summary(await issues(rev, id)),
        [["retitled-target", "never-reviewed", "plan:dec-a"]],
        id,
      );

    // Saving without acknowledging keeps the baseline; acknowledging reviews.
    rev = await save(
      rev,
      { ...stored, title: "Duplicates are rejected" },
      edit("req-b"),
    );
    const kept = await record(rev, "req-b");
    assert.deepEqual(kept.linkBaselines, { "plan:dec-a": r1 });
    const reviewedAt = rev;
    rev = await save(rev, { ...kept, linkReviewRevision: rev }, edit("req-b"));
    const reviewed = await record(rev, "req-b");
    assert.equal(reviewed.linkReviewRevision, reviewedAt);
    assert.equal(reviewed.linkBaselines, undefined);
    assert.deepEqual(await issues(rev, "req-b"), []);
    rev = await save(
      rev,
      item("dec-a", "Retain keys for 2h", [], { detail: "per tenant" }),
      edit("dec-a"),
    );
    const after = await issues(rev, "req-b");
    assert.deepEqual(summary(after), [
      ["retitled-target", "reviewed", "plan:dec-a"],
    ]);
    assert.match(after[0].message, /since this plan reviewed it/);

    // The work page reads each earlier revision as a side of it: what the
    // revision's whole index shows, with the pages changed since parsed
    // (the plan here) and the others read from the rows (the plan of the
    // revision before a Markdown edit).
    const notes = await edits.editArchitectureDocument(
      app.architecture,
      rev,
      "architecture/notes.md",
      "# Notes\n",
      "Notes",
      signal,
    );
    // A plan page the planning rows leave out (its schema written with an
    // escaped slash): an earlier revision holding it, though the active
    // revision holds it too, is read from its text, not the empty rows.
    // (The active revision's own view is the rows', left as it is here.)
    const { text: plan } = await architectureDocument(
      app.architecture,
      notes.id,
      planPath,
    );
    const escaped = await edits.editArchitectureDocument(
      app.architecture,
      notes.id,
      planPath,
      plan.replace("pymtheg.plan/v1", "pymtheg.plan\\/v1"),
      "Escaped",
      signal,
    );
    const later = await edits.editArchitectureDocument(
      app.architecture,
      escaped.id,
      "architecture/notes.md",
      "# Notes\n\nMore.\n",
      "Notes again",
      signal,
    );
    const store = await app.architecture.architectureStore;
    assert.equal(later.id, await architectureHead(app.architecture));
    for (const id of [r1, r2, r4, rev, notes.id, escaped.id]) {
      const side = await readStoreRevisionView(store, id),
        whole = await readStoreViewAsync(store, id);
      assert.equal(side.id, whole.id);
      assert.deepEqual(side.documents, whole.documents, id);
      assert.deepEqual([...side.entities()], [...whole.entities()], id);
      assert.deepEqual([...side.edges()], [...whole.edges()], id);
    }
  }));

test("link baselines and reviews must name a retained version that holds the target", () =>
  withService(async ({ save, record, issues }) => {
    const r1 = await save("", item("seed", "Seed"));
    const r2 = await save(r1, item("dec", "Alpha"));
    const refused = (error, pattern) =>
      error.status === 409 && pattern.test(error.message);
    await assert.rejects(save(r1, item("req", "Uses dec", ["plan:dec"])), (e) =>
      refused(e, /not in the revision this edit started from/),
    );
    await assert.rejects(
      save(
        r2,
        item("req", "Uses dec", ["plan:dec"], { linkReviewRevision: "bogus" }),
      ),
      (e) => refused(e, /does not have/),
    );
    // A stale base that holds the target is the conservative baseline.
    const r3 = await save(r2, item("dec", "Beta"), edit("dec"));
    let rev = await save(r2, item("req", "Uses dec", ["plan:dec"]));
    assert.deepEqual((await record(rev, "req")).linkBaselines, {
      "plan:dec": r2,
    });
    assert.ok(r3);
    assert.deepEqual(summary(await issues(rev, "req")), [
      ["retitled-target", "never-reviewed", "plan:dec"],
    ]);
    await assert.rejects(
      save(
        rev,
        { ...(await record(rev, "req")), linkReviewRevision: "bogus" },
        edit("req"),
      ),
      (e) => e.status === 409,
    );
    // A retained review version without the target: comparison unavailable.
    rev = await save(
      rev,
      { ...(await record(rev, "req")), linkReviewRevision: r1 },
      edit("req"),
    );
    const unknown = await issues(rev, "req");
    assert.deepEqual(summary(unknown), [
      ["unknown-link-review", "reviewed", "plan:dec"],
    ]);
    assert.match(unknown[0].message, /^Comparison unavailable/);

    const index = indexArchitecture([
      {
        path: planPath,
        text: JSON.stringify({
          schema: "pymtheg.plan/v1",
          items: [
            item("dec", "Alpha"),
            item("req", "Uses", ["plan:dec"], {
              linkBaselines: { "plan:dec": "older" },
            }),
          ],
        }),
      },
    ]);
    const missing = openArchitectureWork(
      index,
      new Map([["older", { id: "older", entities: [] }]]),
    ).filter((i) => i.id === "plan:req");
    assert.deepEqual(summary(missing), [
      ["unknown-link-review", "never-reviewed", "plan:dec"],
    ]);
    assert.match(missing[0].message, /^Comparison unavailable/);
    assert.match(missing[0].message, /never reviewed/);
    assert.equal(missing[0].missingRevisions, undefined);
    // A copy without the earlier revision can recover the comparison from history.
    const transferred = openArchitectureWork(index, new Map()).filter(
      (i) => i.id === "plan:req",
    );
    assert.deepEqual(summary(transferred), [
      ["unknown-link-review", "never-reviewed", undefined],
    ]);
    assert.deepEqual(transferred[0].missingRevisions, ["older"]);
  }));

test("the editor names the version each link is compared with", () => {
  const added = "version when this link was added";
  const mixed = {
    linkReviewRevision: "R2",
    originRevision: "R0",
    linkBaselines: { "plan:b": "R3" },
  };
  for (const [planItem, link, revision, state, label] of [
    [
      { linkBaselines: { "plan:a": "R1" } },
      "plan:a",
      "R1",
      "never-reviewed",
      added,
    ],
    [
      { linkReviewRevision: "R2" },
      "plan:a",
      "R2",
      "reviewed",
      "reviewed version",
    ],
    [mixed, "plan:a", "R2", "reviewed", "reviewed version"],
    [mixed, "plan:b", "R3", "never-reviewed", added],
    [{ originRevision: "R0" }, "plan:a", "R0", "never-reviewed", added],
    [{}, "plan:a", undefined, "none", "earlier version"],
  ])
    assert.deepEqual(linkComparisonBase(planItem, link), {
      revision,
      state,
      label,
    });
});
