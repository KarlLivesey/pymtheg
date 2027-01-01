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
import * as access from "../dist/architecture/access.js";
import {
  storeActiveRevisionId,
  storeRevisionsById,
} from "../dist/architecture/store.js";
import { answerPlan, closePlan } from "../dist/studio/plan-reader.js";
import { startStudio } from "../dist/studio/server.js";
import { sayStillFits, takeBackFits } from "../dist/studio/plan-still-fits.js";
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

test("records that still fit what changed are said so in one save, or none of them", () =>
  withService(async ({ app, root, save, record, issues }) => {
    const held = {},
      ask = (what, given) =>
        answerPlan(app, held, { what, ask: { limit: 10, ...given } }, signal);
    let rev = await save("", item("a", "Alpha"));
    rev = await save(rev, item("b", "Beta"));
    rev = await save(
      rev,
      item("open", "Undecided", [], { status: "proposed" }),
    );
    for (const id of ["r1", "r2", "r3"])
      rev = await save(rev, item(id, "Rests " + id, ["plan:a"]));
    rev = await save(rev, item("both", "On both", ["plan:a", "plan:b"]));
    const reword = async (id, acceptance) => {
      const { id: saved } = await studio.savePlanItem(
        app,
        rev,
        { ...(await record(rev, id)), acceptance },
        "Reworded",
        signal,
        edit(id),
      );
      rev = saved;
    };
    const before = rev;
    await reword("a", "another");
    const reworded = rev;
    await reword("b", "another");
    // Each cause stands once, what most rests on first; its records by pages,
    // and each with what else changed under it.
    const { sections, revision } = await ask("causes");
    assert.equal(revision, rev);
    assert.deepEqual(
      sections.map(({ sort, lines }) => [
        sort,
        ...lines.map(({ cause, resting }) => `${cause} ${resting}`),
      ]),
      [
        // Both were accepted, and are to be decided again with other words.
        ["undecided", "plan:a 1", "plan:b 1", "plan:open 1"],
        ["changed", "plan:a 4", "plan:b 1"],
      ],
    );
    const page = await ask("causeRecords", { cause: "plan:a", limit: 3 });
    assert.deepEqual(
      [page.name, page.canFit, page.total, page.items.length],
      ["Alpha", true, 4, 3],
    );
    assert.equal(new Set(page.items.map((one) => one.since.seen)).size, 1);
    // When it was changed last is known from the plan's own history.
    const plan = await access.open(app.architecture, true);
    assert.equal(
      page.changed.at,
      storeRevisionsById(plan, [reworded])[0].created,
    );
    const last = (await ask("causeRecords", { cause: "plan:a" })).items.at(-1);
    assert.deepEqual([last.id, last.also], ["plan:both", ["“Beta” changed"]]);

    const say = (records, more) =>
      sayStillFits(
        app,
        { revision: rev, cause: "plan:a", source: "Robin", records, ...more },
        signal,
      );
    // One with another change is refused here, and nothing is saved of the rest.
    const { refused } = await say(["plan:r1", "plan:both"]);
    assert.deepEqual(
      refused.map(({ id }) => id),
      ["plan:both"],
    );
    assert.match(refused[0].why, /“Beta” changed\. Look at both/);
    // So is what somebody saw as it was before it changed again.
    const stale = await say(["plan:r1"], { revision: before });
    assert.match(stale.refused[0].why, /“Alpha” changed again/);
    assert.equal(
      storeActiveRevisionId(await access.open(app.architecture)),
      rev,
    );

    // One save for both: one version more, and both are looked at.
    const { saved } = await say(["plan:r1", "plan:r2"]);
    const now = await access.open(app.architecture);
    assert.equal(storeActiveRevisionId(now), saved);
    assert.equal(storeRevisionsById(now, [saved])[0].parentId, rev);
    assert.deepEqual(
      [...(await issues(saved, "r1")), ...(await issues(saved, "r2"))],
      [],
    );
    assert.equal((await issues(saved, "r3")).length, 1);
    assert.match(
      (await say(["plan:r1"], { revision: saved })).refused[0].why,
      /somebody did/,
    );
    // Taken back in one, as they were to the letter; not over a later change.
    const both = ["plan:r1", "plan:r2"],
      back = (of) =>
        takeBackFits(
          app,
          { saved: of, records: both, source: "Robin" },
          signal,
        );
    const { saved: again } = await back(saved);
    for (const id of ["r1", "r2"])
      assert.deepEqual(await record(again, id), await record(rev, id));
    ({ saved: rev } = await say(both, { revision: again }));
    const later = rev;
    await reword("r2", "another");
    await assert.rejects(back(later), /r2 was changed since/);
    // Somebody accepts Alpha, gives it an owner and connects it: that is no
    // change for who rests on it, and no other time or words to them.
    const asks = (await ask("causeRecords", { cause: "plan:a" })).changed.at;
    const change = async (id, given) => {
      ({ id: rev } = await studio.savePlanItem(
        app,
        rev,
        { ...(await record(rev, id)), ...given },
        "Changed",
        signal,
        edit(id),
      ));
    };
    await change("a", {
      status: "proposed",
      owner: "kim",
      links: [{ kind: "depends-on", target: "plan:b" }],
    });
    rev = await save(rev, item("r4", "Rests r4", ["plan:a"]));
    await change("a", { status: "accepted" });
    rev = await save(rev, item("r5", "Rests r5", ["plan:a"]));
    await change("a", { acceptance: "yet another" });
    const rests = await ask("causeRecords", { cause: "plan:a" });
    assert.notEqual(rests.changed.at, asks);
    const seenAs = (id) =>
      rests.items.find((one) => one.id === `plan:${id}`).since.seen;
    assert.equal(seenAs("r4"), seenAs("r5"));
    // Nobody looked at it for this one since it said something else.
    assert.notEqual(seenAs("r4"), seenAs("r3"));
    await change("a", { owner: "lee" });
    assert.equal(
      (await ask("causeRecords", { cause: "plan:a" })).changed.at,
      rests.changed.at,
    );
    // An answered question is no open one, whatever it rests on.
    rev = await save(
      rev,
      item("q", "Which one?", ["plan:a"], {
        kind: "question",
        status: "proposed",
      }),
    );
    rev = await save(
      rev,
      item("so", "This one", [], {
        links: [{ kind: "satisfies", target: "plan:q" }],
      }),
    );
    rev = await save(
      rev,
      item("o", "And then?", [], { kind: "question", status: "proposed" }),
    );
    await change("a", { acceptance: "once more" });
    assert.deepEqual((await ask("causes")).questions, { open: 1, others: 1 });
    await closePlan(held);
    // As the page asks it: what fits, and that it is taken back.
    const open = await startStudio({ path: root });
    try {
      const post = async (path, body) => {
        const answer = await fetch(
          new URL(`/api/architecture/${path}`, open.url),
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${open.token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          },
        );
        return [answer.status, await answer.json()];
      };
      const records = ["plan:r4", "plan:r5"],
        [status, done] = await post("still-fits", {
          ...{ cause: "plan:a", revision: rev, records },
        });
      assert.equal(status, 200, JSON.stringify(done));
      assert.ok(done.saved);
      const [undone, answer] = await post("still-fits/undo", {
        ...{ saved: done.saved, records },
      });
      assert.equal(undone, 200, JSON.stringify(answer));
    } finally {
      await open.close();
    }
  }));
