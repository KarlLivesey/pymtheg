// SPDX-License-Identifier: MIT
// Editing plans and documents in Studio: refused edits change nothing,
// concurrent and recovered edits merge or conflict visibly, and duplicate
// IDs stay visible until resolved.
import { architectureDraftViewSchema } from "../dist/architecture/draft.js";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { newPlanItem } from "../dist/architecture/planning.js";
import * as studioService from "../dist/studio/service.js";
import * as queries from "../dist/studio/service-architecture-queries.js";
import * as edits from "../dist/architecture/edits.js";
import { architectureDocument } from "../dist/architecture/store-document.js";
import * as imports from "../dist/architecture/imports.js";
import { recordPickerPage } from "../dist/studio/service-record-picker.js";
import { revisionView } from "../dist/studio/service-revision-index.js";
import { changePlanVersion } from "../dist/architecture/plan-versions-store.js";
import { indexArchitecture } from "../dist/architecture/model.js";

const signal = new AbortController().signal;
const planPath = "architecture/plan.json";
const item = (id, title, extra = {}) => ({
  ...newPlanItem(id),
  title,
  owner: "team",
  ...extra,
});
const target = (id, itemIndex) => ({
  document: planPath,
  originalId: id,
  ...(itemIndex === undefined ? {} : { itemIndex }),
});
const dependsOn = (to) => ({ links: [{ kind: "depends-on", target: to }] });
async function inRoot(run) {
  const root = await mkdtemp(join(tmpdir(), "pym-planning-")),
    open = [];
  try {
    await run(() => {
      const app = studioService.createStudioService(root);
      open.push(app);
      return app;
    }, root);
  } finally {
    for (const app of open) await studioService.close(app);
    await rm(root, { recursive: true, force: true });
  }
}
// A saved revision's whole index: a save answers with its ID only.
const indexAt = async (app, revision) =>
  (await queries.architectureOverview(app.architecture, revision)).index;
const planText = async (app, revision) =>
  (await architectureDocument(app.architecture, revision, planPath)).text;

test("edits that would overwrite, duplicate or silently break records are refused", () =>
  inRoot(async (studio, root) => {
    const app = studio();
    let state = await studioService.savePlanItem(
      app,
      "",
      item("R1", "Referenced", { detail: "Important reasoning" }),
      "First",
      signal,
    );
    const first = state.id;
    state = await studioService.savePlanItem(
      app,
      state.id,
      item("R2", "Consumer", dependsOn("plan:R1")),
      "Link",
      signal,
    );
    const matches = await recordPickerPage(app.architecture, {
      scope: "planning",
      query: "r1 reasoning",
      offset: 0,
      limit: 1,
    });
    assert.deepEqual(
      matches.items.map((i) => i.id),
      ["plan:R1"],
    );
    state = await imports.importArchitecture(
      app.architecture,
      "Other plan",
      [
        {
          path: "notes/other.json",
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [item("OTHER", "Other")],
          }),
        },
      ],
      signal,
    );
    state = await edits.editArchitectureDocument(
      app.architecture,
      state.id,
      "notes/decision.md",
      "Keep this",
      "Note",
      signal,
      true,
    );
    const plan = JSON.parse(await planText(app, state.id)),
      raw = (change) => {
        const copy = structuredClone(plan);
        change(copy.items);
        return JSON.stringify(copy);
      };
    const refusals = [
      [
        () =>
          studioService.savePlanItem(
            app,
            state.id,
            item("R1", "New idea"),
            "New",
            signal,
          ),
        /already exists/,
      ],
      [
        () =>
          studioService.savePlanItem(
            app,
            state.id,
            item("OTHER", "x"),
            "Rename",
            signal,
            target("R2"),
          ),
        /is the ID of “.*” already/,
      ],
      [
        () =>
          studioService.savePlanItem(
            app,
            state.id,
            item("RENAMED", "x"),
            "Rename",
            signal,
            target("R1"),
          ),
        /connected with it by that: “/,
      ],
      [
        () =>
          studioService.savePlanItem(
            app,
            state.id,
            item("R3", "x", dependsOn("R03")),
            "Bad link",
            signal,
          ),
        /missing or ambiguous/,
      ],
      [
        () =>
          studioService.savePlanItem(
            app,
            state.id,
            item("R4", "x", { evidenceRevision: "nonexistent" }),
            "Bad",
            signal,
          ),
        /evidence revision is not retained/,
      ],
      [
        () =>
          edits.editArchitectureDocument(
            app.architecture,
            state.id,
            planPath,
            raw((items) => (items[0].id = "RENAMED")),
            "Raw",
            signal,
          ),
        /without a target/,
      ],
      [
        () =>
          edits.editArchitectureDocument(
            app.architecture,
            state.id,
            planPath,
            raw((items) => (items[0].id = "R2")),
            "Dup",
            signal,
          ),
        /already used/,
      ],
      [
        () =>
          edits.editArchitectureDocument(
            app.architecture,
            state.id,
            planPath,
            "{broken",
            "Bad JSON",
            signal,
          ),
        /Planning JSON is invalid/,
      ],
      [
        () =>
          edits.editArchitectureDocument(
            app.architecture,
            state.id,
            "notes/decision.md",
            "Replace",
            "Bad",
            signal,
            true,
          ),
        /already exists/,
      ],
    ];
    for (const [edit, error] of refusals) await assert.rejects(edit(), error);
    assert.equal(
      (await queries.architectureOverview(app.architecture)).index.id,
      state.id,
      "nothing was committed",
    );
    assert.equal(
      (await queries.architectureRecord(app.architecture, state.id, "plan:R1"))
        .data.detail,
      "Important reasoning",
    );
    const renamed = await studioService.savePlanItem(
      app,
      state.id,
      item("R1", "Safe new title"),
      "Title",
      signal,
      target("R1"),
    );
    assert.ok(
      (await indexAt(app, renamed.id)).edges.some(
        (e) => e.to === "plan:R1" && !e.unresolved,
      ),
    );
    // Another spelling of a document path, and a version name too long for
    // a design folder, are refused before anything is saved.
    await assert.rejects(
      studioService.savePlanItem(
        app,
        renamed.id,
        item("R1", "Aliased"),
        "Alias",
        signal,
        { document: "architecture//plan.json", originalId: "R1" },
      ),
      /spelt one way/,
    );
    await assert.rejects(
      changePlanVersion({ root, action: "start", id: "🧭".repeat(22) }),
      /too long to name a design file/,
    );
    // So is a record ID too long for its design file, created or renamed.
    await assert.rejects(
      changePlanVersion({
        root,
        action: "start",
        id: "v0",
        items: [{ item: "🧭".repeat(22), title: "Long" }],
      }),
      /record ID .* too long to name a design file/,
    );
    await assert.rejects(
      studioService.savePlanItem(
        app,
        renamed.id,
        item("🧭".repeat(22), "Long"),
        "Create",
        signal,
      ),
      /record ID .* too long to name a design file/,
    );
    assert.equal(
      (await queries.architectureOverview(app.architecture)).index.id,
      renamed.id,
    );
    // A record the open version still counts cannot be deleted by a raw edit.
    await changePlanVersion({
      root,
      action: "start",
      id: "v1",
      items: [{ item: "R2" }],
    });
    const available = await recordPickerPage(app.architecture, {
      scope: "plan",
      notInVersion: "v1",
      query: "",
      offset: 0,
      limit: 20,
    });
    assert.deepEqual(
      available.items.map((i) => i.id),
      ["plan:R1"],
    );
    const head = (await queries.architectureOverview(app.architecture)).index
      .id;
    const current = JSON.parse(await planText(app, head));
    current.items = current.items.filter((i) => i.id !== "R2");
    await assert.rejects(
      edits.editArchitectureDocument(
        app.architecture,
        head,
        planPath,
        JSON.stringify(current),
        "Delete",
        signal,
      ),
      /still in use: R2 \(planned in open version v1\)/,
    );
    // Restoring an earlier checkpoint saves it again as a new checkpoint,
    // unless that would delete a record still in use.
    await assert.rejects(
      edits.restoreArchitectureRevision(app.architecture, first, signal),
      /still in use: R2/,
    );
    const restored = await edits.restoreArchitectureRevision(
      app.architecture,
      state.id.slice(0, 12),
      signal,
    );
    assert.notEqual(restored.id, state.id);
    assert.equal(
      (
        await queries.architectureRecord(
          app.architecture,
          restored.id,
          "plan:R1",
        )
      ).data.title,
      "Referenced",
    );
  }));

test("stale and recovered edits merge unrelated changes and refuse same-record conflicts", () =>
  inRoot(async (studio) => {
    let app = studio();
    const other = studio();
    const initial = await studioService.savePlanItem(
      app,
      "",
      item("R1", "Original"),
      "Initial",
      signal,
    );
    await studioService.saveArchitectureDraft(app, 0, {
      kind: "plan",
      baseRevision: initial.id,
      item: item("R1", "Recovered draft"),
      target: target("R1"),
    });
    await studioService.savePlanItem(
      other,
      initial.id,
      item("R2", "Unrelated"),
      "Other session",
      signal,
    );
    await studioService.close(app);
    app = studio();
    const recovered = (await studioService.architectureDraft(app)).draft;
    let merged = await studioService.savePlanItem(
      app,
      recovered.baseRevision,
      recovered.item,
      "Recovered edit",
      signal,
      recovered.target,
    );
    const mergedIndex = await indexAt(app, merged.id);
    assert.deepEqual(
      ["plan:R1", "plan:R2"].map(
        (id) => mergedIndex.entities.find((e) => e.id === id).name,
      ),
      ["Recovered draft", "Unrelated"],
    );
    await assert.rejects(
      studioService.savePlanItem(
        other,
        initial.id,
        item("R1", "Stale edit"),
        "Conflict",
        signal,
        target("R1"),
      ),
      /planning record changed/,
    );
    assert.equal(
      (await queries.architectureOverview(other.architecture)).index.id,
      merged.id,
    );
    assert.equal(
      (await studioService.architectureDraft(app)).draft.item.title,
      "Recovered draft",
    );

    const noteBase = await edits.editArchitectureDocument(
      app.architecture,
      merged.id,
      "notes.md",
      "Original",
      "Add note",
      signal,
    );
    await studioService.savePlanItem(
      other,
      noteBase.id,
      item("R3", "Later work"),
      "Later",
      signal,
    );
    merged = await edits.editArchitectureDocument(
      app.architecture,
      noteBase.id,
      "notes.md",
      "Updated",
      "Historical",
      signal,
    );
    assert.equal(
      (await queries.architectureRecord(app.architecture, merged.id, "plan:R3"))
        .data.id,
      "R3",
    );
    await assert.rejects(
      edits.editArchitectureDocument(
        other.architecture,
        noteBase.id,
        "notes.md",
        "Conflicting",
        "Conflict",
        signal,
      ),
      /document changed/,
    );
    assert.equal(
      (await architectureDocument(other.architecture, merged.id, "notes.md"))
        .text,
      "Updated",
    );
    assert.equal(
      (await architectureDocument(other.architecture, noteBase.id, "notes.md"))
        .text,
      "Original",
    );

    // A reviewed deletion can be undone against the new base only.
    const deleted = await edits.editArchitectureDocument(
      app.architecture,
      merged.id,
      planPath,
      JSON.stringify({ schema: "pymtheg.plan/v1", items: [] }),
      "Delete records",
      signal,
    );
    await assert.rejects(
      studioService.savePlanItem(
        app,
        merged.id,
        item("R1", "Restore"),
        "Stale",
        signal,
        target("R1", 0),
      ),
      /record changed/,
    );
    const restored = await studioService.savePlanItem(
      app,
      deleted.id,
      item("R1", "Restore"),
      "Restore",
      signal,
      target("R1", 0),
    );
    assert.deepEqual(
      (await indexAt(app, restored.id)).entities
        .filter((e) => e.id.startsWith("plan:"))
        .map((e) => e.name),
      ["Restore"],
    );
    // Drafts per tab: one a running Studio keeps for its tab is offered to
    // another Studio's tab, never moved, and its own tab saves on; once that
    // Studio stops, the next tab to open takes it over as its own.
    await studioService.saveArchitectureDraft(
      app,
      (await studioService.architectureDraft(app)).version,
      null,
    );
    const tabDraft = (title) => ({
      kind: "plan",
      baseRevision: restored.id,
      item: item("R1", title),
      target: target("R1", 0),
    });
    const kept = await studioService.saveArchitectureDraft(
      app,
      0,
      tabDraft("Tab A"),
      "tabA",
    );
    const offered = await studioService.architectureDraft(other, "tabB");
    assert.deepEqual(
      [offered.draft, offered.elsewhere?.tab, offered.elsewhere?.writer],
      [null, "tabA", undefined],
    );
    await studioService.saveArchitectureDraft(
      app,
      kept.version,
      tabDraft("Tab A again"),
      "tabA",
    );
    await studioService.close(app);
    const adopted = await studioService.architectureDraft(other, "tabC");
    assert.equal(adopted.draft.item.title, "Tab A again");
    // Two tabs open together on a left draft (a browser restoring them):
    // one takes it over, and each reply reads as the client reads it.
    await studioService.saveArchitectureDraft(
      other,
      adopted.version,
      null,
      "tabC",
    );
    const writer = studio();
    await studioService.saveArchitectureDraft(
      writer,
      0,
      tabDraft("Left"),
      "tabW",
    );
    await studioService.close(writer);
    const together = await Promise.all(
      ["tabX", "tabY"].map((tab) =>
        studioService.architectureDraft(other, tab),
      ),
    );
    for (const reply of together) architectureDraftViewSchema.parse(reply);
    assert.deepEqual(
      together
        .map((r) => r.draft?.item.title ?? r.elsewhere?.draft.item.title)
        .sort(),
      ["Left", "Left"],
    );
    // After a restart on the same address, the reloaded tab reclaims its own
    // draft before a second tab opens: the second tab is only offered it, and
    // the first saves on.
    const before = studio();
    const reloaded = await studioService.saveArchitectureDraft(
      before,
      0,
      tabDraft("Reloaded"),
      "tabR",
    );
    await studioService.close(before);
    const after = studio();
    const reread = await studioService.architectureDraft(after, "tabR");
    assert.equal(reread.draft.item.title, "Reloaded");
    assert.equal(
      (await studioService.architectureDraft(after, "tabS")).draft,
      null,
    );
    // A tab that read the draft as left behind before the claim (loading
    // at the same time) cannot take it: the claim moved its version on.
    await assert.rejects(
      studioService.saveArchitectureDraft(after, 0, null, "tabS2", {
        tab: "tabR",
        version: reloaded.version,
      }),
      /changed in another session/,
    );
    const resaved = await studioService.saveArchitectureDraft(
      after,
      reread.version,
      tabDraft("Reloaded again"),
      "tabR",
    );
    // A stopped Studio's draft that sorts after live ones still becomes a
    // fresh tab's own; the live drafts stay where they are.
    const stopped = studio();
    await studioService.saveArchitectureDraft(
      stopped,
      0,
      tabDraft("Orphan"),
      "tabZZ",
    );
    await studioService.close(stopped);
    assert.equal(
      (await studioService.architectureDraft(after, "tabFresh")).draft.item
        .title,
      "Orphan",
    );
    assert.deepEqual(await studioService.architectureDraft(after, "tabR"), {
      version: resaved.version,
      draft: resaved.draft,
    });
  }));

test("duplicate plan IDs keep every definition visible until one is resolved", () =>
  inRoot(async (studio) => {
    const app = studio(),
      first = item("REQ-1", "Keep accepted writes", {
        detail: "Keep user data",
      }),
      second = {
        ...first,
        title: "Second definition",
        detail: "Different purpose",
      };
    let state = await studioService.savePlanItem(
      app,
      "",
      first,
      "First",
      signal,
    );
    const search = () =>
      recordPickerPage(app.architecture, {
        scope: "planning",
        query: "REQ-1",
        exactFirst: true,
        offset: 0,
        limit: 1,
      });
    assert.equal((await search()).items[0].id, "plan:REQ-1");
    state = await imports.importArchitecture(
      app.architecture,
      "Copied plan",
      [{ path: "notes/copied-plan.json", text: await planText(app, state.id) }],
      signal,
    );
    const conflicts = async () =>
      (await indexAt(app, state.id)).entities.filter(
        (e) => e.conflictOf === "plan:REQ-1",
      ).length;
    assert.equal(await conflicts(), 2);
    assert.deepEqual((await search()).items, []);
    // Whoever asks by that ID hears that, and the IDs they have instead.
    await assert.rejects(
      queries.architectureRecord(app.architecture, state.id, "plan:REQ-1"),
      {
        status: 404,
        several: "plan:REQ-1",
        message: /^REQ-1 is there more than once\..*plan:REQ-1@/,
      },
    );
    state = await studioService.savePlanItem(
      app,
      state.id,
      item("REQ-9", "Unrelated"),
      "Unrelated",
      signal,
    );
    assert.equal(await conflicts(), 2);
    assert.ok(
      (await indexAt(app, state.id)).entities.some(
        (e) => e.id === "plan:REQ-9",
      ),
    );
    // The ID a conflict gave the native definition is taken too: neither a
    // new record nor a rename may use it.
    const generated = (await indexAt(app, state.id)).entities
      .find((e) => e.conflictOf === "plan:REQ-1" && e.document === planPath)
      .id.slice(5);
    await assert.rejects(
      studioService.savePlanItem(
        app,
        state.id,
        item(generated, "Clash"),
        "Clash",
        signal,
      ),
      /already exists/,
    );
    await assert.rejects(
      studioService.savePlanItem(
        app,
        state.id,
        item(generated, "Unrelated"),
        "Rename",
        signal,
        { document: planPath, originalId: "REQ-9" },
      ),
      /is the ID of “.*” already/,
    );
    // The record picker's pages, as main answered them on this design:
    // every record, the native plan's, those with their own identity, and
    // a search.
    const page = async (scope, query = "") =>
      (
        await recordPickerPage(app.architecture, {
          scope,
          query,
          offset: 0,
          limit: 100,
        })
      ).items.map((i) => [i.id, i.name, i.document]);
    assert.deepEqual(
      {
        targets: await page("targets"),
        plan: await page("plan"),
        planning: await page("planning"),
        search: await page("targets", "unrelated"),
      },
      {
        targets: [
          [
            "document:architecture/plan.json",
            "architecture/plan.json",
            "architecture/plan.json",
          ],
          [
            "plan:REQ-1@4bff6c2f294e002cbf3f1ff854bdf79a785c4f135b6dd1f0c0e2a68b332abc56",
            "Keep accepted writes",
            "architecture/plan.json",
          ],
          ["plan:REQ-9", "Unrelated", "architecture/plan.json"],
          [
            "document:notes/copied-plan.json",
            "notes/copied-plan.json",
            "notes/copied-plan.json",
          ],
          [
            "plan:REQ-1@5fbae85923bb083fb1fdef777345551f67803c95af00efe3e9df25538b58b63a",
            "Keep accepted writes",
            "notes/copied-plan.json",
          ],
        ],
        plan: [
          [
            "plan:REQ-1@4bff6c2f294e002cbf3f1ff854bdf79a785c4f135b6dd1f0c0e2a68b332abc56",
            "Keep accepted writes",
            "architecture/plan.json",
          ],
          ["plan:REQ-9", "Unrelated", "architecture/plan.json"],
        ],
        planning: [["plan:REQ-9", "Unrelated", "architecture/plan.json"]],
        search: [["plan:REQ-9", "Unrelated", "architecture/plan.json"]],
      },
    );
    // The picker walks each record's listing (the rows' view here): its
    // entity without the hashes and search text, a conflict renamed alike.
    const { view } = await revisionView(app.architecture);
    assert.ok(view.nativeRows);
    const listed = (e) => {
      const copy = { ...e };
      for (const field of [
        "contentHash",
        "reviewHash",
        "relationshipHash",
        "searchText",
      ])
        delete copy[field];
      return copy;
    };
    assert.deepEqual(
      [...view.listing()].map(listed),
      [...view.entities()].map(listed),
    );
    assert.ok(
      [...view.listing()].some(
        (e) => e.id === "plan:REQ-9" && !("contentHash" in e),
      ),
    );
    await assert.rejects(
      studioService.savePlanItem(
        app,
        state.id,
        item("REQ-10", "x", dependsOn("plan:REQ-1")),
        "Link",
        signal,
      ),
      /missing or ambiguous/,
    );
    state = await studioService.savePlanItem(
      app,
      state.id,
      item("REQ-2", "Distinct"),
      "Resolve copy",
      signal,
      { document: "notes/copied-plan.json", originalId: "REQ-1" },
    );
    assert.equal(await conflicts(), 0);
    assert.deepEqual(await page("planning", "DATA plan:req-1"), [
      ["plan:REQ-1", "Keep accepted writes", planPath],
    ]);
    const fixedIndex = await indexAt(app, state.id);
    assert.ok(
      ["plan:REQ-1", "plan:REQ-2"].every((id) =>
        fixedIndex.entities.some((e) => e.id === id),
      ),
    );

    // Two definitions in one file: the edit must name which one.
    const file = "notes/dup.json";
    state = await imports.importArchitecture(
      app.architecture,
      "Same-file duplicate",
      [
        {
          path: file,
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [first, second],
          }),
        },
      ],
      signal,
    );
    await assert.rejects(
      studioService.savePlanItem(
        app,
        state.id,
        { ...second, id: "REQ-3" },
        "Ambiguous",
        signal,
        {
          document: file,
          originalId: "REQ-1",
        },
      ),
      /particular conflicting definition/,
    );
    const fixed = await studioService.savePlanItem(
      app,
      state.id,
      { ...second, id: "REQ-3" },
      "Resolve",
      signal,
      {
        document: file,
        originalId: "REQ-1",
        itemIndex: 1,
      },
    );
    assert.deepEqual(
      JSON.parse(
        (await architectureDocument(app.architecture, fixed.id, file)).text,
      ).items.map((i) => i.title),
      [first.title, second.title],
    );
    assert.equal(
      JSON.parse(
        (await architectureDocument(app.architecture, fixed.id, file)).text,
      ).items[1].id,
      "REQ-3",
    );
    // Only a record that alone had an ID says that it had it.
    const renamed = await studioService.savePlanItem(
      app,
      fixed.id,
      { ...second, id: "REQ-4" },
      "Rename",
      signal,
      { document: file, originalId: "REQ-3" },
    );
    assert.deepEqual(
      JSON.parse(
        (await architectureDocument(app.architecture, renamed.id, file)).text,
      ).items.map((i) => i.previousIds),
      [undefined, ["REQ-3"]],
    );
    // A new record sent without an ID gets the first one no record has or
    // a conflict claims, as the whole index names them: R1 is claimed by
    // two conflicting definitions only, R2 by an imported record.
    state = await imports.importArchitecture(
      app.architecture,
      "Readable IDs",
      [
        {
          path: "notes/ids.json",
          text: JSON.stringify({
            schema: "pymtheg.plan/v1",
            items: [item("R1", "One"), item("R1", "Again"), item("R2", "Two")],
          }),
        },
      ],
      signal,
    );
    const claimed = new Set(
      (await indexAt(app, state.id)).entities.flatMap((e) => [
        e.id,
        e.conflictOf,
      ]),
    );
    let next = 1;
    while (claimed.has("plan:R" + next)) next++;
    const added = await studioService.savePlanItem(
      app,
      state.id,
      { ...item("R0", "Fresh"), id: "" },
      "Fresh",
      signal,
    );
    assert.deepEqual(
      [added.record, added.entity, next],
      ["R" + next, "plan:R" + next, 3],
    );
    // Saves reused each unchanged document's kept index result: the head
    // index equals a fresh full index of the same documents.
    const { index } = await queries.architectureOverview(app.architecture);
    const fresh = indexArchitecture(
      await Promise.all(
        index.documents.map(async ({ path }) => ({
          path,
          text: (await architectureDocument(app.architecture, index.id, path))
            .text,
        })),
      ),
    );
    for (const part of ["entities", "edges", "warnings", "documents"])
      assert.deepEqual(index[part], fresh[part], part);
  }));

test("an invalid draft keeps the saved recovery copy; a closed session refuses changes", () =>
  inRoot(async (studio) => {
    const app = studio();
    const saved = await studioService.saveArchitectureDraft(app, 0, {
      kind: "document",
      baseRevision: "",
      label: "Unfinished",
      document: { path: "notes.md", text: "The still-needed decision" },
    });
    await assert.rejects(
      studioService.saveArchitectureDraft(app, saved.version, {
        kind: "plan",
        item: {},
      }),
    );
    // The limit bounds the stored draft, so text at the limit is refused.
    await assert.rejects(
      studioService.saveArchitectureDraft(app, saved.version, {
        ...saved.draft,
        document: { path: "notes.md", text: "x".repeat(16 * 1024 * 1024) },
      }),
      /Architecture draft exceeds 16 MiB/,
    );
    assert.deepEqual(await studioService.architectureDraft(app), saved);
    await studioService.close(app);
    await assert.rejects(
      imports.importArchitecture(
        app.architecture,
        "Too late",
        [{ path: "notes.md", text: "Closed" }],
        signal,
      ),
      /closing/,
    );
    await assert.rejects(
      studioService.saveArchitectureDraft(app, saved.version, null),
      /closing/,
    );
  }));
