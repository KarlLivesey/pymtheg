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
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";
import { loadDesignTextForRead } from "../dist/architecture/design-read.js";
import { askSchema, replySchema } from "../dist/architecture/question.js";
import {
  answerQuestion,
  askQuestion,
} from "../dist/architecture/questions-change.js";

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

    // Who does Y, how far it is, what it is connected with and that its links
    // were reviewed is no change of what Y says.
    const y = await record(rev, "y");
    rev = await save(
      rev,
      {
        ...y,
        linkReviewRevision: rev,
        owner: "Pat",
        status: "accepted",
        links: [...y.links, { kind: "supports", target: "plan:c" }],
      },
      edit("y"),
    );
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
      await queries.architectureWork(app.architecture, app.sources, rev);
      assert.ok(once > 0);
      assert.equal(looks, once);
    } finally {
      fs.lstatSync = lstatSync;
      syncBuiltinESMExports();
    }

    // An answer is no change of the question it answers: neither the decision
    // it makes nor what waits for it is to be reviewed. A baseline to the
    // question is there, as 0.9.20 wrote it too.
    const sam = { name: "Sam", is: "person" };
    const answer = async (words, question = "Q1") =>
      (
        await answerQuestion({
          root,
          question,
          by: sam,
          reply: replySchema.parse({ words }),
        })
      ).revision;
    ({ revision: rev } = await askQuestion({
      root,
      by: { name: "Claude", is: "agent" },
      ask: askSchema.parse({ title: "Where?" }),
    }));
    // Evidence is another matter: what was tried can have been tried for the
    // answer before, or before there was one.
    const tried = (id, evidenceRevision) =>
      item(id, "Tried", ["plan:Q1"], {
        evidence: "It works",
        evidenceRevision,
      });
    rev = await save(rev, item("w", "Waits", ["plan:Q1"]));
    await save(rev, tried("early", rev));
    rev = await answer("Files");
    rev = await save(rev, tried("late", rev));
    assert.deepEqual(await issues(rev, "late"), []);
    const decided = await record(rev, "Q1-answer");
    await save(
      rev,
      {
        ...decided,
        links: [...decided.links, { kind: "satisfies", target: "plan:c" }],
      },
      edit("Q1-answer"),
    );
    rev = await answer("A table");
    for (const id of ["w", "Q1-answer"]) {
      const { linkBaselines } = await record(rev, id);
      assert.ok(linkBaselines["plan:Q1"], id);
      assert.deepEqual(summary(await issues(rev, id)), [], id);
    }
    for (const id of ["early", "late"])
      assert.deepEqual(
        summary(await issues(rev, id)),
        [["stale-evidence", undefined, "plan:Q1"]],
        id,
      );
    // A question that was put into the plan as any record is one as well.
    rev = await save(rev, item("h", "Which?", [], { kind: "question" }));
    await save(rev, item("wh", "Waits", ["plan:h"]));
    await answer("This", "h");
    rev = await answer("That", "h");
    for (const id of ["wh", "h-answer"]) {
      assert.ok((await record(rev, id)).linkBaselines["plan:h"], id);
      assert.deepEqual(summary(await issues(rev, id)), [], id);
    }
    // What else the decision is linked to is told, and so is a question that
    // asks something else now.
    for (const id of ["c", "Q1"])
      rev = await save(
        rev,
        { ...(await record(rev, id)), detail: "Other words" },
        edit(id),
      );
    const asksOther = ["changed-target", "never-reviewed", "plan:Q1"];
    assert.deepEqual(summary(await issues(rev, "w")), [asksOther]);
    assert.deepEqual(summary(await issues(rev, "Q1-answer")), [
      asksOther,
      ["changed-target", "never-reviewed", "plan:c"],
    ]);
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
    let state = await imports.importArchitecture(
      app.architecture,
      "Initial",
      payments("Retry twice."),
      signal,
      { source, mode: "add" },
    );
    const target = state.entities.find((e) => e.kind === "heading").id;
    await edits.editArchitectureDocument(
      app.architecture,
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
      await imports.previewArchitectureImport(
        app.imports,
        "Both",
        input,
        signal,
      )
    ).conflicts[0];
    const ready = await imports.previewArchitectureImport(
      app.imports,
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
    state = await imports.commitPreparedArchitectureImport(
      app.imports,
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
      await imports.importArchitecture(
        app.architecture,
        "New upstream",
        payments("Retry five times."),
        signal,
        { source, mode: "refresh" },
      )
    ).id;
    const warning = (await diverged(rev))[0];
    assert.match(warning.message, /local copy.*payments.md/);
    assert.equal(
      (await architectureDocument(app.architecture, rev, "payments.md")).text,
      "# Payments\n\nNever retry.\n",
      "the local choice is unchanged",
    );
    app = await restart();
    assert.ok((await diverged(rev)).length, "the warning survives restart");
    const record = await queries.architectureRecord(
      app.architecture,
      rev,
      "plan:R1",
    );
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
