// SPDX-License-Identifier: MIT
// The state a record is shown with, wherever that is. One after the other: the
// hooks that count what is judged again are of the whole process.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cp,
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { copyFileSync, renameSync } from "node:fs";
import {
  forgetKeptAnswers,
  keptAnswerHooks,
} from "../dist/architecture/plan-status-memo.js";
import { statusCarryHooks } from "../dist/architecture/plan-status-carry.js";
import { storagePath } from "../dist/storage/local.js";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import {
  createCodeLink,
  removeCodeLink,
} from "../dist/architecture/code-links.js";
import {
  changePlanVersion,
  planItemDetail,
  planCodeStatuses,
  planVersionStatus,
} from "../dist/architecture/plan-versions-store.js";
import { newPlanItem } from "../dist/architecture/planning.js";
import { removePlanRecord } from "../dist/architecture/plan-remove.js";
import { editPlanned } from "../dist/studio/code-graph-planning.js";
import * as studio from "../dist/studio/service.js";
import { architectureHead } from "../dist/architecture/access.js";
import { planShownStates } from "../dist/architecture/plan-shown-state.js";
import {
  answerPlan,
  askPlan,
  closePlan,
  standsSoon,
} from "../dist/studio/plan-reader.js";
import { codeAttentionHooks } from "../dist/studio/code-attention.js";
import { executeGraph } from "../dist/graph/commands.js";
import {
  askQuestion,
  withdrawQuestion,
} from "../dist/architecture/questions-change.js";
import { readQuestion } from "../dist/architecture/questions-read.js";
import { versionEntry } from "../dist/architecture/plan-versions-table.js";
import {
  closeArchitectureStore,
  openArchitectureStore,
} from "../dist/architecture/store.js";
import { planRecord } from "../dist/architecture/plan-rows.js";
import { howItStands, studioState } from "../dist/shared/stands.js";

import { loadDesignText } from "../dist/architecture/design-load.js";
import { writer, tsSource, project } from "./code-links-fixture.ts";

test("one rule says how a record stands, from what is known of it", () => {
  const mine = (question) => question === "Q4";
  const held = { waitsForAnswers: ["Q9", "Q4"] },
    others = { waitsForAnswers: ["Q9"] },
    drift = { drift: true };
  // Who waits for me comes first, then what its code says, then its own state.
  for (const [facts, mark, word] of [
    [{ state: "planned" }, "planned", "to build"],
    [{ state: "planned", ...held }, "waits", "waits for you"],
    [{ state: "planned", ...others }, "planned", "to build"],
    // A choice is decided, and work is done. What is proposed is not decided,
    // or not built yet, by what it is; of one not known neither is said.
    [{ state: "proposed", kind: "decision" }, "proposed", "to decide"],
    [{ state: "accepted", kind: "risk" }, "accepted", "decided"],
    [{ state: "proposed", kind: "component" }, "planned", "to build"],
    [{ state: "unplanned", kind: "component" }, "planned", "not planned yet"],
    [{ state: "proposed" }, "proposed", "proposed"],
    [{ state: "accepted", kind: "requirement" }, "accepted", "accepted"],
    [{ state: "built" }, "built", "done"],
    [{ state: "built", ...drift }, "drifted", "drifted"],
    [{ state: "built", ...drift, ...held }, "waits", "waits for you"],
    // What is not done cannot have come apart.
    [{ state: "planned", ...drift }, "planned", "to build"],
    [{ state: "dropped", ...drift }, "dropped", "left out"],
    [{ state: "superseded", kind: "decision" }, "dropped", "replaced"],
    [{ state: "planned", kind: "question" }, "proposed", "to decide"],
    [{ state: "built", kind: "question" }, "accepted", "answered"],
  ]) {
    const shown = howItStands(facts, mine);
    assert.deepEqual(
      [shown.mark, shown.word],
      [mark, word],
      JSON.stringify(facts),
    );
  }
  // Without anybody who looks nothing waits for them.
  assert.equal(howItStands({ state: "planned", ...held }).word, "to build");
});

test("each state says what it comes from, and what to do next", async () => {
  // Each state says what it comes from, from where it was judged.
  const reasoned = await project();
  try {
    const at = { root: reasoned, writer };
    const part = (item, parent) => ({ item, title: item, parent });
    const component = (item) => ({ item, title: item, kind: "component" });
    await changePlanVersion({
      ...at,
      action: "start",
      id: "v1",
      items: [
        { item: "F", title: "start()", kind: "function", parent: "MADE" },
        { item: "R", title: "Nothing yet" },
        component("OWN"),
        part("OWN1", "OWN"),
        component("MADE"),
        component("OPEN"),
        part("OPEN1", "OPEN"),
        component("GONE"),
        part("GONE1", "GONE"),
        component("HOLLOW"),
        part("HOLLOW1", "HOLLOW"),
        component("LEFT"),
        part("LEFT1", "LEFT"),
        { item: "Q", title: "Which?", kind: "question" },
        { item: "QGONE", title: "Whether?", kind: "question" },
        {
          item: "D",
          title: "This",
          kind: "decision",
          status: "accepted",
          connections: [{ kind: "satisfies", to: "Q" }],
        },
      ],
    });
    const starts = {};
    for (const record of ["F", "OWN"])
      starts[record] = (
        await createCodeLink({ ...at, record, selector: "start" })
      ).link.id;
    for (const item of ["GONE", "QGONE", "HOLLOW1"])
      await changePlanVersion({ ...at, action: "drop", item });
    await changePlanVersion({ ...at, action: "disable", item: "LEFT" });
    const { states: why } = await planShownStates(at, [
      "F",
      "R",
      "OWN",
      "MADE",
      "OPEN",
      "GONE",
      "LEFT",
      "Q",
      "QGONE",
      "D",
    ]);
    assert.deepEqual(
      [...why].map(([id, { state, because }]) => [id, state, because]),
      [
        ["F", "built", "code"],
        ["R", "planned", "nothing"],
        ["OWN", "built", "code"],
        ["MADE", "built", "parts"],
        ["OPEN", "planned", "parts"],
        ["GONE", "dropped", "version"],
        ["LEFT", "disabled", "version"],
        ["Q", "answered", "satisfier"],
        ["QGONE", "dropped", "version"],
        ["D", "accepted", "status"],
      ],
    );
    // Dropped is not withdrawn: once it is, it does not come back in v2.
    const gone = { ...at, question: "QGONE" };
    const sam = { name: "Sam", is: "person" };
    const { already } = await withdrawQuestion({ ...gone, by: sam });
    assert.equal(already, false);
    // And what to do next, told from the same reads.
    const held = {};
    const service = studio.createStudioService(reasoned);
    const next = async (...ids) => {
      const told = {};
      for (const id of ids) {
        const { next } = await answerPlan(
          service,
          held,
          { what: "version", id: "plan:" + id },
          new AbortController().signal,
        );
        told[id] = next;
      }
      return told;
    };
    try {
      assert.deepEqual(await next("R", "OPEN", "GONE", "LEFT", "HOLLOW", "F"), {
        R: { do: "build", owner: undefined },
        OPEN: { do: "wait" },
        GONE: { do: "nothing", why: "dropped", version: "v1" },
        LEFT: { do: "nothing", why: "left-out", version: "v1" },
        HOLLOW: { do: "no-parts-left" },
        F: { do: "nothing", why: "done" },
      });
      // A later version: what was dropped or left out was so in the one
      // before; a finished component has work again with a new part.
      await changePlanVersion({
        ...at,
        action: "finish",
        next: { id: "v2" },
        rest: "carry",
        reason: "later",
      });
      assert.equal((await readQuestion(gone)).stands, "set-aside");
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [
          { item: "NEW", title: "New part", parent: "MADE", owner: "ann" },
          { item: "F", note: "Said in other words." },
          { ...component("ONLY"), requires: "parts" },
        ],
      });
      await changePlanVersion({ ...at, action: "drop", item: "F" });
      await changePlanVersion({ ...at, action: "drop", item: "OWN1" });
      assert.deepEqual(
        await next("GONE", "LEFT", "MADE", "NEW", "ONLY", "OWN"),
        {
          GONE: { do: "nothing", why: "dropped", version: "v1" },
          LEFT: { do: "nothing", why: "left-out", version: "v1" },
          MADE: {
            do: "parts",
            parts: [{ id: "plan:NEW", name: "New part" }],
            more: 0,
          },
          NEW: { do: "build", owner: "ann" },
          // Code of its own would not count.
          ONLY: { do: "add-parts" },
          OWN: { do: "nothing", why: "done" },
        },
      );
      // Only the record changed: its code is not said to have changed.
      await editPlanned(
        service,
        {
          item: "OWN",
          note: "Said in other words.",
        },
        new AbortController().signal,
      );
      assert.deepEqual(await next("OWN"), {
        OWN: { do: "still-fits", link: starts.OWN, code: "start", more: 0 },
      });
      await changePlanVersion({
        ...at,
        action: "plan",
        items: [{ item: "OWN" }],
      });
      // Its code is linked already: what is left is to change it.
      assert.deepEqual(await next("OWN"), {
        OWN: { do: "change-code", owner: undefined, version: "v2" },
      });
      const reason = "Another shop has it";
      await changePlanVersion({ ...at, action: "drop", item: "OWN", reason });
      // Dropped, it asks for no work, whatever its link says.
      assert.deepEqual(await next("OWN"), {
        OWN: { do: "nothing", why: "dropped", version: "v2", reason },
      });
      // Moved with the same text, its code is not said to have changed.
      await changePlanVersion({ ...at, action: "replan", item: "F" });
      await writeFile(join(reasoned, "ts", "moved.ts"), tsSource);
      await rm(join(reasoned, "ts", "app.ts"));
      await executeGraph({ command: "index", root: reasoned });
      assert.deepEqual(await next("F"), {
        F: {
          do: "moved-code",
          to: "ts/moved.ts",
          link: starts.F,
          code: "start",
          more: 0,
        },
      });
      // Code that was never read is neither changed nor gone.
      await closePlan(held);
      await rm(storagePath(reasoned, "graph"), { force: true });
      assert.deepEqual(await next("F"), {
        F: { do: "read-code", link: starts.F, code: "start", more: 0 },
      });
    } finally {
      await closePlan(held);
      await studio.close(service);
    }
  } finally {
    await rm(reasoned, { recursive: true, force: true });
  }
});

test("the states are kept between calls while nothing they read changes", async () => {
  // The pass is kept between calls (the same answer object) only while
  // nothing it reads changed: a version change, a link change and an
  // edit of the linked code, re-indexed, are each read afresh.
  const fresh = await project();
  try {
    const at = { root: fresh, writer };
    const read = async () => (await planCodeStatuses(at)).statuses;
    await changePlanVersion({
      ...at,
      action: "start",
      id: "v1",
      items: [{ item: "F1", title: "start()", kind: "function" }],
    });
    const linked = await createCodeLink({
      ...at,
      record: "F1",
      selector: "start",
    });
    const first = await read();
    assert.equal(first.F1, "built");
    assert.equal(await read(), first);
    await changePlanVersion({
      ...at,
      action: "plan",
      items: [{ item: "F2", title: "stop()", kind: "function" }],
    });
    const versioned = await read();
    assert.notEqual(versioned, first);
    assert.deepEqual([versioned.F1, versioned.F2], ["built", "planned"]);
    await removeCodeLink({ ...at, link: linked.link.id });
    assert.equal((await read()).F1, "planned");
    const relinked = await createCodeLink({
      ...at,
      record: "F1",
      selector: "start",
    });
    assert.equal((await read()).F1, "built");
    // The store's file replaced under a read that has opened it (a
    // restore: the same revision with F1's link removed, F2's kept): what
    // that read saw is not kept as the answer for the file now there.
    const f2Link = await createCodeLink({
      ...at,
      record: "F2",
      selector: "lookup",
    });
    const db = storagePath(fresh, "planning");
    copyFileSync(db, db + ".swap");
    const { DatabaseSync: Sqlite } = await import("node:sqlite");
    const swap = new Sqlite(db + ".swap");
    swap
      .prepare("UPDATE code_links SET removed = 1 WHERE id = ?")
      .run(relinked.link.id);
    swap.close();
    keptAnswerHooks.beforeKey = () => {
      keptAnswerHooks.beforeKey = undefined;
      renameSync(db + ".swap", db);
    };
    try {
      await read();
      assert.equal(keptAnswerHooks.beforeKey, undefined);
      assert.equal((await read()).F1, "planned");
    } finally {
      keptAnswerHooks.beforeKey = undefined;
    }
    await createCodeLink({ ...at, record: "F1", selector: "start" });
    assert.equal((await read()).F1, "built");
    // After a save, the statuses kept for the revision before it are
    // carried, and only the records the save can change are judged again:
    // each changed record and what its parent and satisfies connections
    // reach, before and after (plan-status-carry.ts). Each answer equals
    // a full pass.
    const plan = (items) => changePlanVersion({ ...at, action: "plan", items });
    await plan([
      { item: "C1", title: "Clock", kind: "component" },
      { item: "C2", title: "Timer", kind: "component" },
      { item: "F1", parent: "C1" },
      { item: "F2", parent: "C1" },
      { item: "X1", title: "tick()", kind: "function", parent: "C1" },
      { item: "Q1", title: "Which tick?", kind: "question" },
      { item: "Q2", title: "Which timer?", kind: "question" },
      {
        item: "D1",
        title: "Tick each second",
        kind: "decision",
        connections: [{ kind: "satisfies", to: "Q1" }],
      },
    ]);
    await read();
    const ways = [];
    statusCarryHooks.read = (how) => ways.push(how);
    const judged = [];
    // The plan's list as a reader that stays open gives it, and as one
    // that judges every record anew does: the same after every save.
    const app = studio.createStudioService(fresh);
    const staying = {};
    const lists = async (held) => {
      const views = [];
      const { signal } = new AbortController();
      for (const view of ["all", "next", "built", "attention"]) {
        const { items, total } = await answerPlan(
          app,
          held,
          { what: "list", ask: { view, offset: 0, limit: 500 } },
          signal,
        );
        views.push({ view, total, items });
      }
      // And what each record's page says of it.
      for (const id of ["F1", "F2", "C1", "Q1", "D1"])
        views.push(
          await answerPlan(
            app,
            held,
            { what: "version", id: "plan:" + id },
            signal,
            // One defined twice has no page under its own ID.
          ).catch((error) => error.message),
        );
      return views;
    };
    await lists(staying);
    const again = {},
      kept = {};
    const after = async (shape, save) => {
      const { basis } = staying.plan.standing,
        { again: looked } = codeAttentionHooks;
      await save();
      const once = {};
      const now = await lists(staying);
      const { standing } = staying.plan;
      again[shape] = standing.again;
      // Whether the order was kept, and how many records alone were
      // compared with the code (none where all were).
      kept[shape] = [
        standing.basis === basis,
        codeAttentionHooks.again - looked,
      ];
      assert.deepEqual(now, await lists(once), shape);
      await closePlan(once);
      ways.length = 0;
      const carried = await read();
      const [how] = ways;
      await forgetKeptAnswers(fresh);
      assert.deepEqual(carried, await read(), shape);
      judged.push([shape, how.carried ?? how.full]);
    };
    try {
      await after("edit", () => plan([{ item: "F1", title: "begin()" }]));
      await after("parent moved", () => plan([{ item: "F2", parent: "C2" }]));
      await after("satisfies added", () =>
        plan([{ item: "F2", connections: [{ kind: "satisfies", to: "Q2" }] }]),
      );
      await after("satisfies removed", () =>
        plan([{ item: "F2", disconnect: [{ kind: "satisfies", to: "Q2" }] }]),
      );
      await after("made of parts", () =>
        plan([{ item: "C2", requires: "parts" }]),
      );
      await after("link lost", () =>
        removeCodeLink({ ...at, link: f2Link.link.id }),
      );
      await after("question answered", () =>
        plan([{ item: "D1", status: "accepted" }]),
      );
      // Its answer's own text changed: the question is judged again.
      await after("answer edited", () =>
        plan([{ item: "D1", title: "Tick each half second" }]),
      );
      // X1 removed and added again in one save, another kind and parent.
      await after("removed and added", () =>
        plan([
          { item: "X9", renameFrom: "X1" },
          { item: "X1", title: "Ticker", kind: "component", parent: "C2" },
        ]),
      );
      await after("removed", () => removePlanRecord({ ...at, item: "X9" }));
      // Shapes judged in full: a record whose own ID starts with plan:,
      // a save whose earlier text cannot be read, and an ID defined twice.
      // A load of the folder (the first and last here) writes every code
      // link again, so it is judged in full for that before anything else.
      const folder = join(fresh, ".pymtheg/design/plan");
      await after("own ID starts with plan:", async () => {
        const f2 = JSON.parse(
          await readFile(join(folder, "records/F2.json"), "utf8"),
        );
        await writeFile(
          join(folder, "records/plan%3AZ1.json"),
          JSON.stringify({ ...f2, id: "plan:Z1", title: "z()", links: [] }),
        );
        await writeFile(
          join(folder, "order"),
          (await readFile(join(folder, "order"), "utf8")) + "plan%3AZ1\n",
        );
      });
      // While it is there, any save is judged in full, an edit of
      // another record too.
      await after("edited beside a plan: ID", () =>
        plan([{ item: "Q2", title: "Which timer, then?" }]),
      );
      await after("plan: ID removed", async () => {
        await rm(join(folder, "records/plan%3AZ1.json"));
        await writeFile(
          join(folder, "order"),
          (await readFile(join(folder, "order"), "utf8")).replace(
            "plan%3AZ1\n",
            "",
          ),
        );
      });
      await after("earlier text unreadable", async () => {
        await plan([{ item: "F1", title: "start()" }]);
        const db = new Sqlite(storagePath(fresh, "planning"));
        try {
          const snapshot = (checkpoint) =>
            db
              .prepare("SELECT snapshot FROM checkpoints WHERE id = ?")
              .get(checkpoint).snapshot;
          const head = db
            .prepare("SELECT value FROM meta WHERE key = 'active'")
            .get().value;
          const { parent } = db
            .prepare(
              "SELECT parent FROM checkpoint_parents WHERE checkpoint = ?",
            )
            .get(head);
          const gone = db
            .prepare(
              "SELECT hash FROM documents WHERE revision = ?1 AND path LIKE '%.json' EXCEPT SELECT hash FROM documents WHERE revision = ?2",
            )
            .all(snapshot(parent), snapshot(head));
          assert.ok(gone.length);
          for (const { hash } of gone)
            db.prepare("DELETE FROM blobs WHERE hash = ?").run(hash);
        } finally {
          db.close();
        }
      });
      // The folder refuses a native ID listed twice; a plan document
      // beside it defining a native record's ID again is accepted.
      await after("defined twice", async () => {
        const f1 = JSON.parse(
          await readFile(join(folder, "records/F1.json"), "utf8"),
        );
        await mkdir(join(fresh, ".pymtheg/design/documents"), {
          recursive: true,
        });
        await writeFile(
          join(fresh, ".pymtheg/design/documents/merged.json"),
          JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [{ ...f1, kind: "component", title: "Merged" }],
          }),
        );
      });
      await after("defined twice, then edited", () =>
        plan([{ item: "F1", title: "start again()" }]),
      );
      await after("code indexed anew", async () => {
        await writeFile(
          join(fresh, "ts", "app.ts"),
          tsSource.replaceAll("start", "open"),
        );
        await executeGraph({ command: "index", root: fresh });
      });
    } finally {
      statusCarryHooks.read = undefined;
      await closePlan(staying);
      await studio.close(app);
    }
    // Only what a save reaches is judged again, where that is known.
    assert.deepEqual(
      [again["made of parts"], again["link lost"], again.removed],
      [["C2"], ["C2", "F2"], ["C1", "X9"]],
    );
    assert.equal(again["earlier text unreadable"], null);
    // Other words leave the order as it is and are compared with the code
    // for that record alone; what a comparison rests on is compared whole.
    assert.deepEqual(again.edit, []);
    assert.deepEqual(kept.edit, [true, 1]);
    assert.deepEqual(kept["parent moved"], [false, 0]);
    assert.deepEqual(kept["question answered"], [false, 1]);
    assert.deepEqual(kept["earlier text unreadable"], [false, 0]);
    assert.deepEqual(kept["code indexed anew"], [false, 0]);
    assert.deepEqual(judged, [
      ["edit", ["C1", "F1"]],
      ["parent moved", ["C1", "C2", "F2"]],
      ["satisfies added", ["C2", "F2", "Q2"]],
      ["satisfies removed", ["C2", "F2", "Q2"]],
      ["made of parts", ["C2"]],
      ["link lost", "code links changed"],
      ["question answered", ["D1", "Q1"]],
      ["answer edited", ["D1", "Q1"]],
      ["removed and added", ["C1", "C2", "X1", "X9"]],
      ["removed", ["C1", "X9"]],
      ["own ID starts with plan:", "code links changed"],
      ["edited beside a plan: ID", "an ID starts with plan:"],
      ["plan: ID removed", "code links changed"],
      ["earlier text unreadable", "saves not readable"],
      ["defined twice", "code links changed"],
      ["defined twice, then edited", "an ID defined more than once"],
      ["code indexed anew", "code graph changed"],
    ]);
    await writeFile(
      join(fresh, "ts", "app.ts"),
      tsSource.replaceAll("start", "begin"),
    );
    await executeGraph({ command: "index", root: fresh });
    assert.notEqual((await read()).F1, "built");
  } finally {
    await rm(fresh, { recursive: true, force: true });
  }
  // Where nothing is left to build but a question of somebody else, whom it
  // waits for is told of that one, and not of another outside the version.
  const small = await project();
  try {
    const by = { name: "Robin", is: "person" },
      at = { root: small, writer },
      app = studio.createStudioService(small),
      askOf = (title, to, ...held) =>
        askQuestion({
          root: small,
          source: "Test",
          by,
          ask: {
            title,
            situation: "",
            for: to,
            about: held.map((id) => ({ of: "record", id })),
            meanwhile: "waits",
          },
        });
    let revision = "";
    for (const id of ["OUT1", "OUT2"])
      ({ id: revision } = await studio.savePlanItem(
        app,
        revision,
        { ...newPlanItem(id), title: id },
        "Add",
        new AbortController().signal,
        undefined,
        "Studio",
      ));
    // Asked before there is a version it is in none; else it goes into that.
    await askOf("Which wall is it?", "Lee", "OUT1", "OUT2");
    await changePlanVersion({ ...at, action: "start", id: "v1" });
    await askOf("Which port is free?", "agent", "OUT1");
    const held = {},
      ask = { view: "next", offset: 0, limit: 9, yours: [] },
      { total, othersQuestions } = await answerPlan(
        app,
        held,
        { what: "list", ask },
        new AbortController().signal,
      );
    await closePlan(held);
    await studio.close(app);
    assert.deepEqual(
      [total, othersQuestions],
      [0, { count: 1, waitsFor: "agent" }],
    );
  } finally {
    await rm(small, { recursive: true, force: true });
  }
  // Nobody waits for how records of a large plan stand: it is told at once
  // where the reader has the plan as it is now and is at no other work.
  const large = await project(),
    service = studio.createStudioService(large);
  try {
    const save = (items) =>
      changePlanVersion({ root: large, writer, action: "plan", items });
    const many = Array.from({ length: 1_600 }, (_, i) => ({
      item: `L${i}`,
      title: `Record ${i}`,
      kind: "requirement",
    }));
    await changePlanVersion({
      root: large,
      writer,
      action: "start",
      id: "v1",
      items: many,
    });
    const { signal } = new AbortController(),
      asked = { what: "stands", ids: ["plan:L1"] },
      soon = () => standsSoon(service, asked.ids, signal),
      stands = { "plan:L1": { state: "planned", kind: "requirement" } };
    assert.equal(await soon(), undefined);
    assert.deepEqual(await askPlan(service, asked, signal), stands);
    assert.deepEqual(await soon(), stands);
    await save([{ item: "L2", note: "Changed since" }]);
    assert.equal(await soon(), undefined);
    assert.deepEqual(await askPlan(service, asked, signal), stands);
    assert.deepEqual(await soon(), stands);
    const atWork = askPlan(service, { what: "map" }, signal);
    assert.equal(await soon(), undefined);
    await atWork;
    assert.deepEqual(await soon(), stands);
  } finally {
    await studio.close(service);
    await rm(large, { recursive: true, force: true });
  }
});

test("a record has one state for whoever finished, pulled or cloned its version", async () => {
  // One state for a record, in the list and on its page, for whoever
  // finished the version, who pulled it and who cloned it: the open
  // version's judgement, else the status set since the version it was built
  // in ended, else how that ended.
  const stood = await project();
  const others = [];
  // The project as another checkout has it: its files and its design text.
  const checkout = async () => {
    const root = await mkdtemp(join(tmpdir(), "pym-stood-"));
    others.push(root);
    await cp(stood, root, {
      recursive: true,
      filter: (path) => !relative(stood, path).startsWith(".pymtheg"),
    });
    await pull(root);
    await executeGraph({ command: "index", root });
    return root;
  };
  const pull = async (root, change = () => {}) => {
    const design = join(root, ".pymtheg/design");
    await rm(design, { recursive: true, force: true });
    await cp(join(stood, ".pymtheg/design"), design, { recursive: true });
    await change(design);
  };
  // As a release before 0.9.15 finished it.
  const withoutKept = async (design) => {
    const folder = join(design, "versions/v1/entries");
    for (const name of await readdir(folder)) {
      const entry = JSON.parse(await readFile(join(folder, name), "utf8"));
      delete entry.baseline;
      await writeFile(join(folder, name), JSON.stringify(entry) + "\n");
    }
  };
  const signal = new AbortController().signal;
  const statesIn = async (root, items) => {
    const app = studio.createStudioService(root);
    const reader = {};
    try {
      await loadDesignText(root);
      const listed = await answerPlan(
        app,
        reader,
        { what: "list", ask: { view: "all", offset: 0, limit: 100 } },
        signal,
      );
      const { version } = await answerPlan(
        app,
        reader,
        { what: "list", ask: { view: "next", offset: 0, limit: 1 } },
        signal,
      );
      const inList = new Map(listed.items.map((r) => [r.id, r]));
      const { states } = await planShownStates({ root });
      const seen = {};
      for (const item of items) {
        const { status } = await planItemDetail({ root, item });
        // The list tells besides what is decided, and what no version has.
        const row = inList.get("plan:" + item);
        assert.equal(states.get(item).state, status, item);
        assert.equal(
          row.status,
          studioState(status, row.kind, !!version?.open),
          item,
        );
        seen[item] = status;
      }
      return seen;
    } finally {
      await closePlan(reader);
      await studio.close(app);
    }
  };
  try {
    const at = { root: stood, writer };
    const built = "built";
    const cases = [
      // Kind, status as v1 ended, set since, planned again; shown as v1
      // ended, now, and now where v1 kept no status and nobody saw it.
      ["requirement", "proposed", [], false, built, built, built],
      ["requirement", "in-progress", [], false, built, built, built],
      ["requirement", "implemented", [], false, built, built, built],
      ["requirement", "accepted", [], false, built, built, built],
      [
        "requirement",
        "proposed",
        ["superseded"],
        false,
        built,
        "superseded",
        "superseded",
      ],
      [
        "requirement",
        "proposed",
        ["in-progress"],
        false,
        built,
        "in-progress",
        built,
      ],
      [
        "requirement",
        "in-progress",
        ["implemented"],
        false,
        built,
        "implemented",
        built,
      ],
      [
        "requirement",
        "accepted",
        ["proposed"],
        false,
        built,
        "proposed",
        built,
      ],
      // Set back to what it was as v1 ended: v1 counts.
      [
        "requirement",
        "proposed",
        ["superseded", "proposed"],
        false,
        built,
        built,
        built,
      ],
      ["requirement", "proposed", [], true, "planned", "planned", "planned"],
      [
        "requirement",
        "proposed",
        ["in-progress"],
        true,
        "planned",
        "in-progress",
        "in-progress",
      ],
      [
        "requirement",
        "proposed",
        ["superseded"],
        true,
        "planned",
        "superseded",
        "superseded",
      ],
      ["function", "proposed", [], false, built, built, built],
      ["function", "proposed", [], true, "planned", "planned", "planned"],
      [
        "function",
        "proposed",
        ["superseded"],
        false,
        built,
        "superseded",
        "superseded",
      ],
      ["decision", "accepted", [], false, "accepted", "accepted", "accepted"],
      [
        "decision",
        "accepted",
        ["proposed"],
        false,
        "accepted",
        "proposed",
        "proposed",
      ],
      [
        "decision",
        "accepted",
        ["superseded"],
        false,
        "accepted",
        "superseded",
        "superseded",
      ],
      [
        "risk",
        "reviewed",
        ["in-progress"],
        false,
        "reviewed",
        "in-progress",
        "in-progress",
      ],
    ].map(([kind, was, since, planned, ended, now, older], n) => ({
      ...{ item: "S" + n, title: `${kind} ${n}`, kind, was, since, planned },
      shown: { ended, now, older },
    }));
    const items = cases.map(({ item }) => item);
    const expected = (when) =>
      Object.fromEntries(cases.map((c) => [c.item, c.shown[when]]));
    await changePlanVersion({
      ...at,
      action: "start",
      id: "v1",
      items: cases.map(({ item, title, kind, was }) => ({
        item,
        title,
        kind,
        status: was,
      })),
    });
    for (const { item, kind } of cases)
      if (kind === "requirement" || kind === "function")
        await createCodeLink({ ...at, record: item, selector: "start" });
    const pulled = await checkout();
    await statesIn(pulled, items);
    await changePlanVersion({ ...at, action: "finish", next: { id: "v2" } });
    await changePlanVersion({
      ...at,
      action: "plan",
      items: cases.filter((c) => c.planned).map(({ item }) => ({ item })),
    });
    // What an entry keeps is no baseline: not in the finished version, nor
    // in the one it is planned into again.
    const kept = await openArchitectureStore(stood, { readOnly: true });
    const [inV1, inV2] = ["v1", "v2"].map((version) =>
      versionEntry(kept.db, version, "S9"),
    );
    closeArchitectureStore(kept);
    assert.deepEqual(
      [inV1.endedAs, inV1.baseline, inV2.endedAs, Object.keys(inV2.baseline)],
      ["proposed", undefined, undefined, inV1.links],
    );
    await pull(pulled);
    for (const root of [stood, pulled, await checkout()])
      assert.deepEqual(await statesIn(root, items), expected("ended"));
    const app = studio.createStudioService(stood);
    for (const { item, since } of cases)
      for (const status of since) {
        const s = await openArchitectureStore(stood, { readOnly: true });
        const record = planRecord(s.db, item);
        closeArchitectureStore(s);
        await studio.savePlanItem(
          app,
          await architectureHead(app.architecture),
          { ...record, status },
          "Edit",
          signal,
          { document: "architecture/plan.json", originalId: item },
        );
      }
    await studio.close(app);
    await pull(pulled);
    for (const root of [stood, pulled, await checkout()])
      assert.deepEqual(await statesIn(root, items), expected("now"));
    // v1 itself says how it ended, whatever its records are now; only the
    // open version has a second word.
    const rowsOf = async (root, version) => {
      const { items } = (await planVersionStatus({ root, version })).version;
      return Object.fromEntries(
        items.map((i) => [i.item, [i.state, i.status].filter(Boolean)]),
      );
    };
    // So does a record read in it, with the status it had then.
    const D = cases.find(
      ({ kind, shown }) => kind === "decision" && shown.now === "superseded",
    ).item;
    for (const root of [stood, pulled, others.at(-1)])
      assert.equal(
        (await planItemDetail({ root, item: D, version: "v1" })).status,
        "accepted",
      );
    const ofV1 = await rowsOf(stood, "v1");
    assert.deepEqual(
      Object.values(ofV1).flat().sort(),
      cases
        .map(({ kind }) =>
          kind === "decision" || kind === "risk" ? "accepted" : built,
        )
        .sort(),
    );
    for (const root of [pulled, others.at(-1)]) {
      assert.deepEqual(await rowsOf(root, "v1"), ofV1);
      assert.deepEqual(
        Object.values(await rowsOf(root, "v2"))
          .flat()
          .sort(),
        Object.values(await rowsOf(stood, "v2"))
          .flat()
          .sort(),
      );
    }
    assert.ok(
      Object.values(await rowsOf(stood, "v2")).some(([, status]) => status),
    );
    // Finished by an earlier release: the history of who finished it tells
    // the same; elsewhere v1 counts.
    await pull(pulled, withoutKept);
    assert.deepEqual(await statesIn(pulled, items), expected("older"));
    await withoutKept(join(stood, ".pymtheg/design"));
    assert.deepEqual(await statesIn(stood, items), expected("now"));
  } finally {
    for (const root of [stood, ...others])
      await rm(root, { recursive: true, force: true });
  }
});
