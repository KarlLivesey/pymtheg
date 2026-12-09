// SPDX-License-Identifier: MIT
// Attention on plan links: mixed reviewed/new links, local forks of
// imported documents.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studio from "../dist/studio/service.js";
import { loadDesignTextForRead } from "../dist/architecture/design-sync.js";
import {
  studioOverview,
  studioOverviewChecks,
  studioOverviewProgress,
} from "../dist/studio/service-overview.js";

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
        (await studio.architectureRecord(app, rev, "plan:" + id)).data,
      issues: async (rev, id) =>
        (await studio.architectureWork(app, rev)).filter(
          (i) => i.id === "plan:" + id,
        ),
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

test("reviewed and newly added links are tracked separately, and any real change is reported", () =>
  withService(async ({ app, root, save, record, issues }) => {
    let rev = await save("", item("a", "Alpha"));
    rev = await save(rev, item("c", "Gamma"));
    rev = await save(rev, item("y", "Why", ["plan:a"]));
    const reviewedAt = rev;
    rev = await save(
      rev,
      item("x", "Ex", ["plan:y"], { linkReviewRevision: rev }),
    );
    const x = await record(rev, "x");
    const added = rev;
    rev = await save(
      rev,
      { ...x, links: [...x.links, { kind: "depends-on", target: "plan:c" }] },
      edit("x"),
    );
    const both = await record(rev, "x");
    assert.equal(both.linkReviewRevision, reviewedAt);
    assert.deepEqual(both.linkBaselines, { "plan:c": added });

    // Reviewing Y's own links is not a change to Y.
    const y = await record(rev, "y");
    rev = await save(rev, { ...y, linkReviewRevision: rev }, edit("y"));
    assert.deepEqual(await issues(rev, "x"), []);
    rev = await save(rev, item("c", "Gamma 2"), edit("c"));
    rev = await save(
      rev,
      { ...(await record(rev, "y")), status: "superseded" },
      edit("y"),
    );
    assert.deepEqual(summary(await issues(rev, "x")), [
      ["changed-target", "reviewed", "plan:y"],
      ["retitled-target", "never-reviewed", "plan:c"],
    ]);

    // Dropping a review gives the links a baseline instead of no tracking.
    const { linkReviewRevision, ...dropped } = await record(rev, "x");
    assert.ok(linkReviewRevision);
    const droppedAt = rev;
    rev = await save(rev, dropped, edit("x"));
    assert.deepEqual((await record(rev, "x")).linkBaselines, {
      "plan:y": droppedAt,
      "plan:c": added,
    });

    // The head's work page checks the design folder once for its plan reads
    // (answers, linked code, drift), as one read does: each check looks at
    // the folder's top directory.
    const fs = createRequire(import.meta.url)("node:fs");
    const { lstatSync } = fs;
    let looks = 0;
    fs.lstatSync = (path, ...rest) => {
      if (String(path).replaceAll("\\", "/").endsWith("/.pymtheg/design"))
        looks++;
      return lstatSync(path, ...rest);
    };
    syncBuiltinESMExports();
    try {
      await loadDesignTextForRead(root);
      const once = looks;
      looks = 0;
      await studio.architectureWork(app, rev);
      assert.ok(once > 0);
      assert.equal(looks, once);
      // An Overview part whose request is gone (the page asked again after
      // a change) reads nothing, not even the folder.
      looks = 0;
      const gone = AbortSignal.abort();
      for (const part of [
        studioOverview,
        studioOverviewProgress,
        studioOverviewChecks,
      ])
        await assert.rejects(part(app, gone), { name: "AbortError" });
      assert.equal(looks, 0);
    } finally {
      fs.lstatSync = lstatSync;
      syncBuiltinESMExports();
    }
  }));

test("a link to a locally kept fork reports upstream changes until reviewed, across restart", () =>
  withService(async ({ app: first, save, issues, restart }) => {
    let app = first;
    const source = {
        id: "payments",
        label: "Payment requirements",
        kind: "upload",
      },
      payments = (text) => [
        { path: "payments.md", text: "# Payments\n\n" + text + "\n" },
      ],
      diverged = async (rev) =>
        (await issues(rev, "R1")).filter((w) => w.kind === "diverged-target");
    let state = await studio.importArchitecture(
      app,
      "Initial",
      payments("Retry twice."),
      signal,
      { source, mode: "add" },
    );
    const target = state.entities.find((e) => e.kind === "heading").id;
    await studio.editArchitectureDocument(
      app,
      state.id,
      "payments.md",
      "# Payments\n\nNever retry.\n",
      "Local",
      signal,
    );
    const input = {
      documents: payments("Retry three times."),
      source,
      mode: "refresh",
    };
    const conflict = (
      await studio.previewArchitectureImport(app, "Both", input, signal)
    ).conflicts[0];
    const ready = await studio.previewArchitectureImport(
      app,
      "Both",
      {
        ...input,
        resolutions: [
          {
            path: conflict.path,
            localHash: conflict.localHash,
            incomingHash: conflict.incomingHash,
            choice: "keep-both",
          },
        ],
      },
      signal,
    );
    state = await studio.commitPreparedArchitectureImport(
      app,
      ready.token,
      signal,
    );
    let rev = await save(state.id, {
      ...newPlanItem("R1"),
      title: "Use local policy",
      links: [{ kind: "depends-on", target }],
    });
    assert.deepEqual(await diverged(rev), [], "a new link reviews both copies");
    rev = (
      await studio.importArchitecture(
        app,
        "New upstream",
        payments("Retry five times."),
        signal,
        { source, mode: "refresh" },
      )
    ).id;
    const warning = (await diverged(rev))[0];
    assert.match(warning.message, /local copy.*payments.md/);
    assert.equal(
      (await studio.architectureDocument(app, rev, "payments.md")).text,
      "# Payments\n\nNever retry.\n",
      "the local choice is unchanged",
    );
    app = await restart();
    assert.ok((await diverged(rev)).length, "the warning survives restart");
    const record = await studio.architectureRecord(app, rev, "plan:R1");
    rev = (
      await studio.savePlanItem(
        app,
        rev,
        { ...record.data, linkReviewRevision: rev },
        "Reviewed upstream",
        signal,
        edit("R1"),
      )
    ).id;
    assert.deepEqual(await diverged(rev), []);
  }));
